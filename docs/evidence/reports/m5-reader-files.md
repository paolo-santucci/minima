# M5 native reader and files verification

This report belongs to the M5 increment (typed file outcomes, local import, retained failed save with retry, locator fallback, reader notices and accessibility). Its register records are bound to commit `b7e3b77b68a74b9ae576b8f65fb6a18af20d2c5e`, a feature-branch tip. It is not a release and not a pushed CI tip.

Scope is deterministic Linux execution only: cargo library tests, Vitest and mocked Playwright. No installed iOS, Android or Flatpak run has passed, no device screen-reader walkthrough was performed, no device measurement was taken and no live provider was used.

## Evidence policy

- Installed and device obligations are open and recorded as `blocked`. The runbook is [`m5-installed-runtime.md`](../runbooks/m5-installed-runtime.md).
- No M5 record claims a pass in the verified-release tier or the installed-native-smoke environment. `scripts/check-evidence.test.mjs` fails if one does.
- Linux-lane records are supporting evidence at the landed-component or product-wiring tier. They are `pass` at those tiers for the Linux lane only, as recorded in the Results section.
- Measurement figures are proposed and non-device (`minima-measurement-v1`, desktop Playwright environments only). They are not thresholds.

## Register records

| Record | Disposition | What it covers |
| --- | --- | --- |
| `m5-installed-ios-runbook` | blocked | AC-01 to AC-08 and AC-14 on iOS |
| `m5-installed-android-runbook` | blocked | AC-01 to AC-08 and AC-14 on Android |
| `m5-installed-flatpak-runbook` | blocked | AC-01 to AC-08 and AC-14 on Flatpak |
| `m5-device-screen-reader` | blocked | VoiceOver, TalkBack and Orca walkthroughs |
| `m5-native-publication-isolation` | blocked | installed isolation of hostile publications |
| `m5-device-measurements` | blocked | device measurements |
| `m5-linux-*` (seven records) | pass (supporting tier) | Linux-lane supporting tests, never `verified-release` |

## Results

Run on 2026-12-15 on Ubuntu 24.04.5 LTS (container, kernel 7.3.8-300.fc45.x86_64, x86_64), Node v22.24.0, Playwright 1.66.0, rustc 1.100.1, at HEAD `b7e3b77` plus uncommitted documentation. The seven commands below were measured by the orchestrator and re-run by the verification task with identical figures.

| Command | Exit | Result |
| --- | --- | --- |
| `npm run check` | 0 | 0 errors, 0 warnings (359 files) |
| `npm test` | 0 | 50 files, 719 tests passed |
| `npm run build` | 0 | built |
| `npm run test:tooling` | 0 | 248 of 248 passed |
| `npm run check:evidence` | 0 | valid, 38 evidence records, 0 errors |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked` | 0 | 437 passed, 0 failed |
| `npm run test:e2e` | 0 | 256 passed, 2 skipped (Chromium and WebKit, mocked native IPC) |
| `npm audit` | 0 | 0 vulnerabilities |

The 2 skipped e2e tests are per-engine by design: `e2e/files.spec.ts` skips one case on WebKit (OQ-19, WebKit asserts only the empty-FileList cancel path) and `e2e/measurement.spec.ts` skips one non-WebKit case (WebKit-only contract). Neither is a disabled failing test.

### Determinism

Three consecutive runs of the new and modified M5 tests gave identical results each time: Vitest (8 files including `ReaderNotices`, `obsidian-export`, `publication-import`, `reader-resume`, `redaction`) 150 of 150 passed; node tooling (`frontend-capability-scan`, `measurement-record`, `native-config`, `check-evidence`, `docs-policy`) 81 passed, 0 failed; cargo `local_import::` 8, `obsidian_file::` 13, `epub_preflight::` 18 passed; Playwright (`accessibility`, `files`, `measurement`, `reader-files`, `reader-lifecycle`) 76 passed, 2 skipped. No flaky test was observed.

### Complexity

No cyclomatic-complexity analyzer is installed in the repository or the container (none among the `node_modules/.bin` tools, no `lizard` or `scc`), and none was added. Per-file complexity for the touched files is therefore unavailable, not measured.

### App.svelte scan

`git diff ca19924 HEAD -- src/App.svelte` (132 insertions, 36 deletions). The additions are presentation state (`exportOutcome`, `saveStatus`, `resumeFallback`, `statusButton`), a switch on the typed import outcome that maps to a message, and `onretry={() => { readerSession?.retry(); }}`. The retry logic lives in `src/lib/reader-session.ts`; no retry, recovery or outcome state machine was added to `App.svelte`. This is a diff scan by reading, not an automated check.

### Not verified

Installed iOS, Android and Flatpak runs, device screen-reader walkthroughs (VoiceOver, TalkBack, Orca), device measurements, installed isolation of hostile publications and any live provider run have not been performed and are not passed. Their records stay `blocked`, and AC-01 to AC-08 and AC-14 stay open with no closing evidence. The seven `m5-linux-*` records are supporting evidence only. `cargo fmt --check` is red on the inherited tree and was not touched.
