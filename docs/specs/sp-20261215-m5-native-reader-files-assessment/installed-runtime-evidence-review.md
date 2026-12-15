# M5 installed-runtime evidence review (pre-implementation assessment)

Reviewer: code-reviewer (static, read-only). Scope: scripts/native/*, packaging/flatpak, e2e/, docs/evidence/, docs/development.md, accessibility in src/*.svelte. Facts below were read from HEAD of feature/m5-native-reader-files; nothing was executed.

## 1. Summary

The evidence machinery is already strict and shaped around M5/M6: the register has 25 evidence records (tiers landed-component, product-wiring; no verified-release), every obligation family and AC-01..AC-16, G1..G7 are `open`, and three `blocked-*-installed-smoke` records exist. M5 can add deterministic Linux, Vitest and mocked-e2e records and runbooks. It cannot close any AC or G gate, because closing evidence must be a `verified-release` pass in environment `release` (check-evidence.mjs ~L398-439). Every device-only item below stays blocked and must never be worded as passed.

## 2. What can be produced without a device

| Evidence | Lane | Where |
|---|---|---|
| Save settled vs displayed, failed-save retained for explicit retry (FR-18) | Vitest + mocked e2e | reader-session.ts, App.svelte |
| Stale-callback invalidation on book switch (FR-18) | Vitest | reader-session.test.ts |
| Unresolvable CFI falls back, original kept, user told, reader usable (FR-19) | Vitest + e2e | engine.ts, App.svelte, state-repository |
| Suspension resets pace sampling (FR-27) | Vitest (jsdom visibilitychange/blur) | reading-pace.test.ts |
| Reflow keeps logical position (FR-27) | e2e Chromium + WebKit viewport resize | reader.spec.ts |
| Offline import and resume (FR-27) | e2e with network blocked | reader.spec.ts |
| Export: cancel, denied, unavailable, safe-copy, outside-region preservation (FR-05/21) | cargo lib tests on obsidian_file.rs + Vitest on obsidian-note/obsidian-export | see section 4 |
| Archive bounds and supported-EPUB corpus (FR-20, NFR-03) | cargo lib tests on epub_preflight.rs | 8 tests today |
| Iframe/CSP policy as static config assertion | node --test on tauri.conf.json, capabilities/default.json | native-config.test.mjs pattern |
| Keyboard, names, focus walkthroughs (NFR-06, Linux keyboard part) | Playwright | pattern: sync-settings.spec.ts L904 |
| Runbooks and schema for device records | docs + register entries with disposition blocked | scripts/native/*.sh, docs/evidence |

## 3. What needs an installed device or sandbox

- AC-01..AC-05 on iOS/Android/Flatpak, AC-08 (mobile cancel and revoked permission), AC-14 (hostile fixtures on installed app): G2, G3 and G5 evidence is explicitly "device and installed Flatpak execution records".
- NFR-02: native origin and frame isolation executed on iOS, Android and installed Flatpak. The spec says a script-removal fixture alone does not satisfy it, so the Linux-side CSP and sanitizer tests are supporting evidence only.
- NFR-07/08: reference-device timings, 50 MiB peak memory. No measurement tooling exists in src/, scripts/ or e2e/ (grep for performance.mark, benchmark, memory found only sync-internal hits). Thresholds need owner approval after measurement.
- NFR-06: VoiceOver and TalkBack walkthroughs. Playwright covers only the Linux keyboard and name checks.
- Flatpak portal behavior for export (FR-21 on Flatpak) and Android/iOS document pickers.

## 4. Gaps found in code (evidence for spec inputs)

1. **Retry of failed saves (FR-18).** ReaderSession.enqueue (reader-session.ts ~L80) serialises saves and, on failure, calls onError and drops the snapshot. The next save continues, but the failed state is not retained and there is no explicit retry or "durably saved" indicator. Missing: retained-failed-snapshot field, retry entry point, UI state. close() still rethrows the failure, which is good.
2. **Suspension (FR-27).** App.svelte L234-235 resets pace on visibilitychange and blur for every event, including a return to visible. Acceptable for "reset", but there is no test and no Tauri/mobile lifecycle event hook; native suspension is only inferred from the WebView.
3. **Locator fallback (FR-19).** engine.start(state.cfi, ...) at App.svelte L484 sits inside a try whose catch calls fail(e). I found no recovery path that keeps the original CFI separately, falls back to the start of the section or book, and notifies the user. Treat as missing until the author shows otherwise.
4. **Native export (FR-05/21).** obsidian_file.rs has one #[test]. On mobile, choose_obsidian_note returns the error "Direct vault saving is not supported on mobile yet; export a Markdown copy." No typed outcome (saved / cancelled / denied / unavailable / copy-made). The reader page has a browser download path as the copy fallback, but it is not distinguished by outcome. Managed-region conflict logic lives in src/lib/obsidian-note.ts (has tests); the native write is only atomic replacement.
5. **Isolation (FR-20).** engine.ts strips active elements as a second barrier. tauri.conf.json has a restrictive CSP (frame-src blob:, connect-src 'self' ipc:). Missing: a test that asserts the CSP and capability lists, and any proof that publication frames cannot call IPC (only an installed run can show that). capabilities/default.json grants core:default to window "main" only, which is a point to document.
6. **Preflight bound (known M4 follow-up).** epub_preflight.rs does not verify declared sizes of entries other than mimetype. This is FR-20/NFR-03 relevant and testable on Linux.
7. **Accessibility (NFR-06).**
   - src/style.css: button padding .5rem/.7rem gives roughly 32 px height; .status is .75rem with .35rem padding and is the only permanent control. No min-height or 44/48 px rule anywhere. Numeric minima need owner approval, so propose a token, not a hard value.
   - Focus: visible outline exists for button, input and select, but not textarea or .toc/.quote/.book buttons that set border:0; .reader:focus has outline none (programmatic focus target, acceptable).
   - Names: App.svelte L1032 gives the status button aria-label "Toggle reading controls", which overrides the visible "N min left in chapter" text (WCAG 2.5.3 label-in-name). Reader controls toolbar has an accessible name; the highlights panel uses aria-label by panel kind.
   - Keyboard: window keydown handler exists (App.svelte L968). Only sync-settings.spec.ts has an accessibility describe; no reader, library or export walkthrough test.
   - No prefers-reduced-motion rule found in src/ (low risk, no motion seen).
8. **Evidence tooling for installed lanes.** scripts/native/{android,ios,flatpak}.sh plus lib.sh are fully covered by node tests (about 4,000 test lines) and produce *-preflight.json. Installed smoke records are `blocked` placeholders. Nothing yet records per-scenario device protocol steps for AC-01..AC-08 or AC-14.

## 5. Constraints from evidence and docs tooling

- check-evidence.mjs: tier in {landed-component, product-wiring, verified-release}; environment enum includes browser-simulation, linux-library, source-review, installed-native-smoke, release. An installed-native-smoke pass requires tier product-wiring, a product-wiring record needs non-empty reachedPath, verified-release requires environment release plus pass. Closing evidence on an obligation must be a verified-release pass, so M5 records can only appear under `supporting`.
- docs-policy.test.mjs: asserts docs/development.md keeps installed and live lanes "pending/blocked/not/never/unverified", and per-sentence checks reject "passed/verified/validated/confirmed" near "installed" or "live" unless the sentence also carries a negation (no, not, never, unverified, pending, blocked). Forbidden patterns include "installed (smoke|run|build|application) (passed|succeeded|verified)" and "verified-release". Expect a new M5 test of the same shape; M4 already has one (L334, a window of 2,500 chars after "M4").
- Run `npm run test:tooling` and `npm run check:evidence` after editing docs/evidence or docs/development.md. Do not set any M5 record's disposition to pass for an installed environment.
- Playwright mocks a fake window.__TAURI_INTERNALS__; any new or changed IPC command (typed export outcomes, retry) needs mock updates in e2e specs and a lib.rs generate_handler! entry (lib.rs tests scan their own source).

## 6. Risks for the implementer

- Cyclomatic budget: App.svelte already carries reader, library, export and sync composition (L1000+ lines). AGENTS.md says a new job gets a new module: put save-retry state in reader-session.ts, locator recovery in a small TS module, export outcomes in obsidian_file.rs or a new Rust module, not in App.svelte.
- Helper policy: keep lease and settle ordering visible at the call site; do not hide retry inside a helper that also releases the lease.
- Do not claim FR-05 satisfied "on each of the three platforms"; the Linux lane proves the contract only.

## Spec Inputs

**Components and files affected**: src/lib/reader-session.ts (+test), src/App.svelte, src/lib/engine.ts, src/lib/state-repository.ts / reading state types in src/lib/model.ts, src/lib/obsidian-export.ts, src-tauri/src/obsidian_file.rs, src-tauri/src/lib.rs (command list), src-tauri/src/epub_preflight.rs, src/style.css, e2e/reader.spec.ts (+ new accessibility and export specs), docs/evidence/register.json and docs/evidence/reports/m5-*.md, docs/development.md, docs/architecture.md, scripts/docs-policy.test.mjs, scripts/check-evidence.test.mjs, scripts/native-config.test.mjs.

**Patterns to follow**: injected ports and discriminated-union outcomes (reader-session, materialization-session); accessibility spec shape in e2e/sync-settings.spec.ts L904; fake __TAURI_INTERNALS__ helpers in e2e; per-milestone evidence report like m4-materialization.md with landed-component / product-wiring records and `reachedPath`; config-assertion tests in native-config.test.mjs; source-scanning Rust tests in lib.rs.

**Integration constraints**: single lease per book (reader_lease), release only after queued saves settle; no closing evidence below verified-release; docs wording guarded by docs-policy; new IPC requires lib.rs registration plus e2e mock; thresholds for touch targets and performance are owner-approved, so record measurements as proposed, not adopted; CSP and capabilities changes must be mirrored in docs/architecture.md.

**Tech debt**: no non-mimetype declared-size check in preflight; no performance/memory measurement harness; no reader/library/export accessibility e2e; label-in-name mismatch on the chapter-time button; no min touch-target CSS; single Rust test in obsidian_file.rs; failed saves dropped after onError; cargo fmt is red on the inherited tree (format only touched files).

**Test coverage baseline** (counts from file listing and grep, not executed): about 32 sync-area and 13 top-level TS test files in src/lib; Rust tests: reader_lease 11, epub_preflight 8, obsidian_file 1; 7 Playwright specs, of which reader.spec.ts has 2 tests and one accessibility describe exists (sync-settings); about 10,000 lines of tooling tests under scripts/. No run results were obtained by this review.

**Gaps per FR** (T = testable on Linux, D = needs device/sandbox)

- FR-05: exists: native Obsidian file chooser/writer on desktop, browser download copy, mobile error string. Missing: typed outcomes for cancel/denied/unavailable, safe updated-copy fallback path, import via share intent. T: outcome contract and fallback logic. D: OS picker, share intent, revoked permission on iOS/Android/Flatpak portal.
- FR-18: exists: serialised saves, lease released after drain, failure rethrown on close. Missing: retained failed snapshot with explicit retry, saved-vs-displayed indicator, stale-callback test on book change. T: all. D: OS termination and relaunch (AC-05).
- FR-19: exists: nothing identified beyond fail(e) on engine.start. Missing: fallback position, preserved original value, user notice. T: all (engine mocked). D: none beyond AC-04 reflow on device.
- FR-20: exists: preflight (8 tests), element stripping, strict CSP, minimal capability. Missing: declared-size checks, corpus of bounds/supported EPUBs, config assertion tests. T: preflight and static config. D: NFR-02 isolation on three runtimes and AC-14.
- FR-21: exists: managed-region note logic with tests, atomic replace on desktop. Missing: native outside-region/idempotence tests at the file layer, mobile and Flatpak destination handling. T: note and file layer. D: mobile, Flatpak portal, AC-06..AC-08 installed.
- FR-27: exists: pace reset on visibilitychange/blur, typography persistence, chapter time. Missing: tests for suspension reset, reflow position preservation, offline resume under blocked network; touch/temporary control walkthrough. T: all except native suspension signals. D: AC-01, AC-04, AC-05 on devices.
- NFR-06: T Linux keyboard names focus only. D screen readers, touch minima (owner approval). NFR-07/08: T harness only (timings in Chromium/Vitest are not device evidence). NFR-03: T corpus; D max-size device run. NFR-11: T redaction test on export/read errors.
