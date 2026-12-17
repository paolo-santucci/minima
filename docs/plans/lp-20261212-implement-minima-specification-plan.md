# [LP-PLAN] Complete MIN-SPEC-001 for iOS, Android and Linux Flatpak

```yaml
# metadata
project: minima
version: 1.0.0
supersedes: null
context-priority: high
```

**Date**: 2026-12-12  
**Author**: long-plan orchestrator  
**Status**: draft  
**Spec ref**: [Approved implementation specification](../specs/lp-20261212-implement-minima-specification-spec.md)

---

## 1. Context

Complete the remaining launch work for iOS, Android and one Linux Flatpak target. The [code assessment](../specs/lp-20261212-implement-minima-specification-assessment/lp-20261212-implement-minima-specification-assessment.md#spec-inputs) distinguishes working components from reached workflows and verified runtime behavior. At `60eca28`, [CI 48957737097](https://github.com/paolo-santucci/minima/actions/runs/48957737097) passed browser and Linux library checks. The landed reader, Markdown merge, causal journal, native binary transfer, guarded materializers and book-metadata conflict review are the starting point. Installed-app and live-provider acceptance remain open.

## 2. Key Decisions

| Decision | Rationale | Implication |
|---|---|---|
| Bring up all three native platforms early | The current CI does not launch installed apps | Establish build/smoke lanes in Milestone 1; complete signed physical-device and Flatpak upgrade acceptance in Milestone 6. |
| One Linux format and supported target | Owner chose Flatpak; Fedora is proposed | Record the approved host, runtime, SDK and architecture. Validate portal, credential and network behavior in the installed sandbox. |
| Both providers, one active configuration | Both are in launch scope; scope and credentials currently come from callers | Bind production operations to native-approved consent and require independent Dropbox and WebDAV evidence. |
| Ship manual foreground synchronization | Automatic scheduling is outside the approved baseline | Keep a reusable single-flight session, bounded capture, cancel/retry and separate journal, content and application outcomes. |
| Extend landed guarded operations | The current baseline already handles conditional publication, observation updates and live book review | Add missing flows around existing contracts and keep SQLite CAS, exact reviewed heads and reader leases authoritative. |

## 3. Constraints

| Constraint | Source | Value |
|---|---|---|
| Architecture | Spec §5 | Shared Tauri 2/Rust/Svelte/Foliate; SQLite authoritative, typed IPC, native scope and secure storage; no native-write fallback to browser storage. |
| Data and safety | Spec §5.3 | Preserve causal history, guarded revisions, opt-in and fail-closed rights checks; protect user notes and keep offline reading available. |
| Release scope | Spec §2–3 | Coordinated iOS/Android/Flatpak; no DRM, extra Linux formats, simultaneous providers, automatic scheduling or unapproved thresholds. |
| Scheduling | Spec §6 | Relative effort only; no committed date. An unavailable platform lane is recorded as blocked, while independent work can proceed. |
| Approvals | Spec §3.3, §5.3 | Owner approval for accounts, folders, registration, signing, SDK licences and distribution; no production networking before safety gates. |

## 4. Criticalities & Dependencies

### Critical path

- **CP-01** — Locked build baseline and early native bring-up (M1).
- **CP-02** — Native trust followed by orchestration and causal materialization (M2–M4).
- **CP-03** — Installed reader, publication security and file behavior (M5, parallel with M2–M4 after M1).
- **CP-04** — Signed/device/Flatpak and independent live-provider acceptance, then coordinated release approval (M6).

### External dependencies

| Dependency | Owner | Required by | Status |
|---|---|---|---|
| macOS/Xcode, Apple/Android SDKs and tools, Linux Flatpak build environment | Maintainer; owner for accounts/licences | M1, M5–M6 | Pending |
| Supported mobile matrix and one Flatpak target, runtime and architecture | Product owner | M1 proposal; M6 confirmed release matrix | Pending |
| Dropbox app registration/redirect and authorized Dropbox and WebDAV test destinations | Product owner; provider account holder | M2 gated verification, M6 live acceptance | Pending |
| Signed-device access, signing identities, approved release version, distribution and submission | Product owner | M6 | Pending |
| Reference device measurements and acceptance budgets | QA; product owner approves budgets | M5–M6 | Pending |

### Active risks

| Spec Risk ID | Mitigation in plan |
|---|---|
| R-01, R-10 | Verify the approved native configuration and invalidate stale sessions before enabling provider traffic. |
| R-02 | Exercise revision, lease, exact-head and sequence contention before enabling projection, eviction and resolution. |
| R-03 | Record commit, runtime, provider and evidence type; close gates solely with applicable evidence. |
| R-04, R-07, R-11 | Bring up three lanes immediately; validate portal replacement and documented safe fallback. |
| R-05, R-08 | Establish defensive bounds, run device workloads and preserve queued data under limits and interruption. |
| R-06, R-09 | Lock clean-checkout, container and release build paths, including pinned engine preparation. |
| R-12 | Reject unapproved scope changes at milestone handoff. |

## 5. Roadmap

Illustrative sequence only; dates are diagram anchors, not commitments.

```mermaid
gantt
    title Execution dependencies
    dateFormat YYYY-MM-DD
    axisFormat %j
    section Foundations
    Locked baseline and native smoke   :m1, 2026-12-12, 21d
    section Synchronization
    Native trust boundary              :m2, after m1, 14d
    Application orchestration           :m3, after m2, 21d
    Materialization and availability    :m4, after m3, 21d
    section Native behavior
    Reader, files and isolation         :m5, after m1, 28d
    section Coordinated acceptance
    Live providers and release gates    :m6, after m3 m4 m5, 28d
```

## 6. Milestones

### Milestone 1 — Locked baseline and native bring-up

**Target date**: First increment; unscheduled  
**Status**: [ ] in progress  
**Effort**: L  
**Spec phase**: Phase 1  
**FRs in scope**: FR-01, FR-02, FR-03, FR-04, FR-23

**Description**: Establish one reproducible baseline and start native build and runtime smoke on all three platforms.

**Phase transition criteria**
- [x] MC-01 — Evidence register records assessed revision, automated CI scope, reached workflows and unverified gates, with AC-01–16 and G1–G7 traceable.
- [x] MC-02 — Clean-checkout frontend and Cargo builds use reviewed locks in CI, container and release paths and prepare Foliate from a pinned source.
- [ ] MC-03 — Android and iOS scaffolds and the Flatpak build have recorded smoke results for launch, local library and real IPC on Android emulator, iOS simulator and installed Flatpak; signed physical-device and final package acceptance remain at M6.

See the [M1 handoff](../evidence/reports/m1-handoff.md) for verified groundwork and outstanding host requirements.

**SP generation brief**
```yaml
parent_spec: docs/specs/lp-20261212-implement-minima-specification-spec.md
milestone: 1
frs: [FR-01, FR-02, FR-03, FR-04, FR-23]
nfrs: [NFR-09, NFR-10, NFR-12]
risks: [R-03, R-04, R-06, R-09, R-11]
constraints: all from spec §5 and plan §3
input_from_previous: null
```

### Milestone 2 — Native trust boundary

**Target date**: After M1 foundation; unscheduled  
**Status**: [ ] in progress  
**Effort**: XL  
**Spec phase**: Phase 2  
**FRs in scope**: FR-06, FR-07, FR-08, FR-09

**Description**: Introduce one consent-bound native session authority and both provider authorization lifecycles.

**Phase transition criteria**
- [x] MC-01 — Both native transports use the approved destination and secure credential boundary; denied, disabled and unapproved operations issue no provider request.
- [x] MC-02 — Dropbox external-browser PKCE and WebDAV HTTPS setup cover cancellation, reauthorization and invalid/expired authorization, with sanitized outcomes.
- [ ] MC-03 — The conditional-semantics gate rejects incompatible providers in automated tests; an owner-authorized live probe is required before that configuration can sync.

**SP generation brief**
```yaml
parent_spec: docs/specs/lp-20261212-implement-minima-specification-spec.md
milestone: 2
frs: [FR-06, FR-07, FR-08, FR-09]
nfrs: [NFR-01, NFR-02, NFR-04, NFR-11, NFR-12]
risks: [R-01, R-04, R-10, R-11]
constraints: all from spec §5 and plan §3
input_from_previous: "M1 native build/smoke and evidence baseline"
```

### Milestone 3 — Foreground orchestration and status

**Target date**: After M2; unscheduled  
**Status**: [x] completed  
**Effort**: L  
**Spec phase**: Phase 3  
**FRs in scope**: FR-10, FR-11, FR-12, FR-25

**Description**: Wire an application-owned manual sync session and truthful library-level status around current coordinator and transfer primitives.

**Phase transition criteria**
- [x] MC-01 — Deterministic integration tests show bounded capture, one active session, mandatory immutable preparation, cancellation and retention of pending work across retry or restart.
- [x] MC-02 — The UI distinguishes journal convergence, content availability and applied state, reports last success accurately and sanitizes actionable failures.
- [x] MC-03 — Disconnect and switch invalidate stale work, preserve local data and require deliberate destination consent; incomplete production paths remain disabled.

See the [M3 verification report](../evidence/reports/m3-foreground-sync.md) for the mock and Linux library evidence and its limits.

**SP generation brief**
```yaml
parent_spec: docs/specs/lp-20261212-implement-minima-specification-spec.md
milestone: 3
frs: [FR-10, FR-11, FR-12, FR-25]
nfrs: [NFR-01, NFR-04, NFR-05, NFR-06, NFR-10, NFR-11]
risks: [R-01, R-02, R-03, R-10, R-12]
constraints: all from spec §5 and plan §3
input_from_previous: "M2 trusted provider session plus landed coordinator and transport"
```

### Milestone 4 — Materialization, conflicts and content lifecycle

**Target date**: After M3; unscheduled  
**Status**: [x] completed  
**Effort**: XL  
**Spec phase**: Phase 4  
**FRs in scope**: FR-13, FR-14, FR-15, FR-16, FR-17

**Description**: Turn reconciled history into usable reader and catalog changes without overwriting local or unseen edits.

**Phase transition criteria**
- [x] MC-01 — Guarded projection and annotation review preserve exact reviewed heads, update observations atomically, suppress outbox echo and defer active or contended state without loss.
- [x] MC-02 — A migrated library supports verified selective download, offline reopen, guarded eviction/redownload and separate confirmed global tombstones, while preserving annotations and protecting local-only bytes.
- [x] MC-03 — Users can choose a valid remote reading position explicitly; other device history and local pace are not silently replaced.

See the [M4 verification report](../evidence/reports/m4-materialization.md) for the Linux library and mocked browser evidence and its limits.

**SP generation brief**
```yaml
parent_spec: docs/specs/lp-20261212-implement-minima-specification-spec.md
milestone: 4
frs: [FR-13, FR-14, FR-15, FR-16, FR-17]
nfrs: [NFR-03, NFR-05, NFR-06, NFR-08, NFR-10, NFR-11]
risks: [R-02, R-03, R-05, R-08]
constraints: all from spec §5 and plan §3
input_from_previous: "M3 session and status contracts; existing materializers, revision-bound selection and book-metadata review"
```

### Milestone 5 — Native reader, files and publication isolation

**Target date**: After M1; independent of M2–M4; unscheduled  
**Status**: [ ] in progress  
**Effort**: XL  
**Spec phase**: Phase 5  
**FRs in scope**: FR-05, FR-18, FR-19, FR-20, FR-21, FR-27

**Description**: Complete authorized native file workflows and harden installed reading, persistence and publication handling.

**Phase transition criteria**
- [ ] MC-01 — Installed runtime checks cover offline read/resume, touch and temporary controls, reflow, native suspension, retry of failed saves and recoverable locator fallback.
- [ ] MC-02 — Native import and Markdown handling exercise cancellation, revoked permissions and Flatpak portal behavior; outside-region text is preserved and unsafe writes fail or offer a safe copy.
- [ ] MC-03 — Defensive tests cover actual resource bounds, supported EPUBs and installed native publication isolation; accessibility walkthroughs and representative measurements are recorded.

**SP generation brief**
```yaml
parent_spec: docs/specs/lp-20261212-implement-minima-specification-spec.md
milestone: 5
frs: [FR-05, FR-18, FR-19, FR-20, FR-21, FR-27]
nfrs: [NFR-02, NFR-03, NFR-05, NFR-06, NFR-07, NFR-08, NFR-11, NFR-12]
risks: [R-02, R-04, R-05, R-07, R-08, R-11]
constraints: all from spec §5 and plan §3
input_from_previous: "M1 installed runtime lanes; no dependency on M2–M4"
```

### Milestone 6 — Live-provider and coordinated release acceptance

**Target date**: After M3, M4 and M5 and owner authorization; unscheduled  
**Status**: [ ] not started  
**Effort**: XL  
**Spec phase**: Phase 6  
**FRs in scope**: FR-02, FR-03, FR-04, FR-22, FR-24, FR-26

**Description**: Validate release candidates on signed physical mobile devices and the approved Flatpak target, verify each live provider, and assemble the owner’s go/no-go evidence.

**Phase transition criteria**
- [ ] MC-01 — Signed iOS and Android physical installations and the approved Flatpak clean install/upgrade pass applicable local, export, privacy, reliability and accessibility tests.
- [ ] MC-02 — Each provider passes authorized probes and independently recorded installed-runtime acceptance, including two-device reconciliation, interruption, conflicts, availability, revocation, contention and capacity recovery with no silent loss.
- [ ] MC-03 — AC-01–16 and G1–G7 have evidence and owner sign-off; supported matrices, release artifacts, privacy disclosures and current channel requirements are documented, with submission separately authorized.

**SP generation brief**
```yaml
parent_spec: docs/specs/lp-20261212-implement-minima-specification-spec.md
milestone: 6
frs: [FR-02, FR-03, FR-04, FR-22, FR-24, FR-26]
nfrs: [NFR-01, NFR-02, NFR-03, NFR-04, NFR-05, NFR-06, NFR-07, NFR-08, NFR-09, NFR-11, NFR-12]
risks: [R-01, R-03, R-04, R-05, R-06, R-07, R-08, R-10, R-11]
constraints: all from spec §5 and plan §3
input_from_previous: "M3–M5 product flows and native evidence; M1 build locks; M2 provider trust; explicit owner approvals"
```

## 7. Definition of Done

- [ ] Every milestone criterion is evidenced; automation, installed runtime, physical devices and live provider tests remain separately identified.
- [ ] Both providers and all three supported installed artifacts meet the applicable AC-01–16 and G1–G7 criteria.
- [ ] Spec §8 questions are resolved or explicitly deferred without removing a launch requirement.
- [ ] Requirements traceability, development instructions, supported limits, data recovery and release evidence are current.
- [ ] The owner approves release readiness and separately authorizes any submission or publication.

## 8. Plan Changes

- 2026-12-12 — Initial six-milestone plan based on the approved specification and current assessment. No milestone acceptance or release authorization recorded.
- 2026-12-12 — SP-locked-baseline-native-bring-up — Evidence inventory checked (MC-01) and locked tooling checked in CI and the container image (MC-02). Installed Android, iOS and Flatpak smoke remain open (MC-03) — impact: M1 remains active; M2 may start on its own prerequisites because the build/smoke inputs exist, while MC-03 stays with M6/M1 follow-up.
- 2026-12-12 — SP-native-trust-boundary — M2 landed on `feature/m2-native-trust-boundary` (dc0dc10, a65cdb2, 5e41b45, 7dd2f20): caller-scoped transport removed, provider-scoped commands with a single destination policy, provider table with CAS and one-active rule, platform credential port, PKCE + loopback authorization shell, WebDAV consent check, conditional-semantics gate including the Dropbox update/stale phases, lifecycle commands with session generations, Dropbox access-token resolution, transient settings panel, capability/plist/manifest wiring with consistency tooling, and exactly three Flatpak grants. MC-01/MC-02 met by automated evidence; MC-03's live-probe clause remains owner-gated. Not verified: Secret Service round trip (no session bus), Flatpak sandbox (no host), mobile compilation/devices (no toolchains) and live Dropbox/WebDAV. Pushed as `feature/m2-native-trust-boundary` at `95f24e7` with draft PR #5 and green hosted-runner CI (49024789516, 49024810163) and container-image (49024810165) runs, which remain automation evidence only. — impact: M3 can consume the provider session, generation and status contracts; M6 owns the live probes and installed acceptance.
- 2026-12-15 — SP-m4-materialization — M4 merged to `main` as PR #9 (code `d8fe266`, evidence `0c44ae9`, merge `3b0376f`): guarded projection with annotation review and remote resume adoption, content schema v2 with selective download, eviction, redownload and global removal, native EPUB preflight, and foreground projection wired into the manual sync run. MC-01 to MC-03 met by deterministic Linux library, Vitest and mocked-browser evidence; CI on the PR and on `main` passed. Not verified: installed app or real Tauri IPC, mobile, Secret Service, Flatpak sandbox and live Dropbox/WebDAV. Known follow-ups: a large first sync rereads the catalog and journal per book; the preflight does not verify declared sizes of entries other than `mimetype`; a device with no reading position is never offered a single remote one. — impact: M5 and M6 can consume the materialization and content contracts; M6 owns installed and live acceptance.
- 2026-12-15 — SP-m5-native-reader-files — M5 Linux-testable increment on `feature/m5-native-reader-files` (0292ee3, 6f4b75e, 4140be8, 788f6b7, b7e3b77 plus docs): declared-size EPUB preflight, native `import_local_publication` with preflight, typed note-file and export outcomes with safe-copy fallback, retained failed saves with explicit retry, recoverable locator fallback preserving the original, reader notices, Escape/focus accessibility fix, static CSP/capability/sandbox guards, capability scan and redaction tests, measurement record validator and harness, evidence register records and runbook. Verified by deterministic Linux evidence only (check 0 errors, Vitest 719, cargo lib 437, tooling 248, Playwright 256 passed/2 skipped on Chromium and WebKit with mocked IPC, audit 0). MC-01 to MC-03 are NOT met: installed offline/suspension runs, OS picker/share-intent/portal behaviour, native publication isolation (NFR-02), screen-reader walkthroughs and device measurements remain open and registered as blocked. Known gaps: legacy `import_publication` migration path is not preflighted (owner decision needed on refused legacy rows); same-origin sandboxed frames remain a design gap. — impact: M5 stays in progress; M6 owns installed evidence.
