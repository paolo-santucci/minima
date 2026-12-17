# M5 consolidated assessment inputs

Assessed at `ca19924` on main. Four read-only reviewers ran; only the installed-runtime-evidence reviewer saved its full report (`installed-runtime-evidence-review.md`). The other three (reader-lifecycle, files-import-export, publication-isolation) returned findings without saving a file, so only their headline findings are recorded here. Specification and plan agents MUST re-verify these against the code before relying on them.

## Headline findings (reviewer-reported, to be confirmed in code)

### Reader lifecycle (FR-18, FR-19, FR-27)
- `ReaderSession.enqueue` drops a failed snapshot after `onError`; `App.svelte` `persist()` has no result channel. Retry today is accidental (next whole-state snapshot). An explicit retained-failure and retry contract is needed, plus a durable-vs-displayed indicator.
- `FoliateLocatorValidator` in `src/lib/engine.ts` is wired only into materialization (`storage.ts`), not into `showBook`. Reuse it for the FR-19 reader fallback. `engine.start` failures currently go to `fail(e)`.
- `App.svelte` is already large: new retry/recovery state belongs in its own module (AGENTS.md: a new job gets a new module).

### Files import/export (FR-05, FR-21)
- `exportToFile` in `src/lib/obsidian-export.ts` returns an empty string on cancel, which the UI treats like success. Import cancel is just a missing change event. No typed cancel/denied/unavailable outcomes exist.
- Mobile silently falls back to a blob download because `supports_obsidian_file_export` is `cfg!(desktop)`. Share intent import does not exist.

### Publication isolation (FR-20, NFR-02, NFR-03)
- Only `materialization_store.rs` calls `epub_preflight::validate_epub`. Local import and `library_store::validate_bytes` check size and SHA-256 only, so the Rust preflight does not guard import.
- `src-tauri/build.rs` has no AppManifest, so capabilities do not gate the app's custom IPC commands; script running in the app origin can call all of them.
- Vendored foliate-js sets iframe sandbox `allow-same-origin allow-scripts` (WebKit bug 218086); frames are blob: documents, same-origin with the shell. Script stripping and CSP are defence in depth only; the browser e2e `window.parent` probe does not satisfy NFR-02, which needs an installed native origin test. Treat as a design gap.
- Preflight does not verify declared sizes of entries other than `mimetype` (known M4 follow-up).

### Evidence tooling constraints
- Closing an obligation in `docs/evidence/register.json` needs a verified-release pass with environment release; Linux/Vitest/mocked-e2e records can only be "supporting".
- `scripts/docs-policy.test.mjs` fails any sentence pairing "installed" or "live" with passed/verified unless it also carries a negation.

## Installed-runtime reviewer report (verbatim Spec Inputs)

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

