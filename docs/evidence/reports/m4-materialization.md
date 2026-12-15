# M4 materialization and content lifecycle verification

TASK-30 verified the M4 increment on 2026-12-14 against the local code commit
`d8fe2669282649193e9c45ad3a89a75807ab7980`
(`feat(sync): materialize synchronized changes and manage content lifecycle
(M4)`), supplied by the orchestrator on `feature/m4-materialization`. It is not
a release or a pushed CI tip.

The code under test matched that commit. The worktree also held an unstaged
`AGENTS.md` change, untracked local tool and note folders, and, from this task,
the M4 assertions in `scripts/check-evidence.test.mjs`. No production source
changed during verification.

This report records deterministic Linux library and browser-simulation
execution only. No installed application, Tauri WebView, mobile device, Secret
Service session, Flatpak sandbox or live provider was exercised.

## Test-first evidence policy

The M4 policy tests were added before the register rows existed. The first run
of `node --test scripts/check-evidence.test.mjs` produced 12 tests with 11
passing and 1 failing:

```
not ok 11 - 11: M4 materialization evidence uses allowed tiers, the verified commit and reached paths
error: 'the register must record at least one M4 observation'
```

Test 12 (a synthetic `verified-release` record and a record without a commit
fail the policy) passed because it asserts the policy directly. The M3 policy
function became the shared milestone policy; the M3 assertions are unchanged.

## Commands and observed results

All commands ran from the repository root, sequentially. Playwright ran after
the production build had finished.

| Check | Command | Observed result |
|---|---|---|
| Focused frontend units | `npx vitest run` on the 25 `src/**/*.test.ts` files added or changed by the commit | Exit 0; 25 files, 426 tests passed. |
| Frontend units | `npm test` | Exit 0; 45 files, 591 tests passed. |
| Svelte and TypeScript | `npm run check` | Exit 0; 351 files, 0 errors, 0 warnings. |
| Production build | `npm run build` | Exit 0; Vite 6.4.6 transformed 224 modules. |
| Browser E2E | `npx playwright test --workers=2` | Exit 0; 168 tests passed in 39.2 s across Chromium and WebKit, including `materialization-reviews.spec.ts`, `materialization-lifecycle.spec.ts` and `foreground-projection.spec.ts`. |
| Tooling, before the M4 rows | `npm run test:tooling` | Exit 1; 219 tests, 218 passed, 1 failed (the expected test 11 above). |
| Rust library | `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib` | Exit 0; 406 tests passed, 0 failed. Four compiler warnings in the test build (one unused `mut`, one unused variable, two unused functions in `sync_verify.rs`). |
| Scoped Rust format | `rustfmt --edition 2021 --config skip_children=true --check <file>` on each of the 14 Rust files changed by the commit, `lib.rs` included | Exit 0 for all 14. |
| Whole-tree Rust format | `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` | Exit 0; no difference sections. |
| Tooling, after the M4 rows | `npm run test:tooling` | See "Evidence validation" below. |

Clippy, `npm audit` and a native release build were not run.

Toolchain observed: Ubuntu 24.04.5 LTS userland in the development container
(x86_64), Node.js 22.24.0, npm 10.9.9, Rust/Cargo 1.100.1, rustfmt 1.11.0,
Playwright 1.66.0 with Chromium revision 1259 and WebKit revision 2405.

## Formatting baseline

Earlier milestones reported formatting drift in `book_conflict.rs`,
`library_store.rs`, `obsidian_file.rs` and `reading_store.rs`, and the M4 plan
expected it to remain. It does not: those four files are among the 14 changed by
the verified commit and are format-clean there. Checked as isolated files at the
parent commit they had 2, 11, 7 and 10 difference sections, and `lib.rs` had 1.
This task reformatted nothing.

## Register rows and what they prove

Both rows are bound to `d8fe266…`, use `provider: "n/a"` and carry a reached
path.

| Evidence ID | Environment | Tier | What was executed |
|---|---|---|---|
| `m4-native-materialization-store` | `linux-library` | `landed-component` | The locked Rust library suite, which includes the materialization store and commands, content store, reader lease and EPUB preflight. The artifact digest is `sha256` of `src-tauri/src/materialization_store.rs` at the verified commit. |
| `m4-materialization-lifecycle-wiring` | `browser-simulation` | `product-wiring` | Vitest, the production web build and the Chromium/WebKit Playwright suite, with the reviews, lifecycle and projection specs reaching the App-owned materialization session. The artifact is this report. |

What the rows do **not** prove:

- The browser specs run against a mocked `window.__TAURI_INTERNALS__` or the
  local-only preview. No real native IPC round trip executed.
- The Rust row is component evidence only. It does not exercise a database
  migration on a device, a live credential store or a mobile platform.
- No Dropbox or WebDAV provider was contacted.
- No installed smoke and no `verified-release` evidence exists for M4.

`MC-03` of M1, the live-probe clause of M2 `MC-03` and the release gates
`G1`–`G7` stay open.

## Known limitation carried forward

A large first synchronization rereads the catalog and journal once per book
during foreground projection. Its cost was not measured here.

## Evidence validation

After the register rows, this report and the README section were written:

| Command | Observed result |
|---|---|
| `node --test scripts/check-evidence.test.mjs` | Exit 0; 12 tests passed. |
| `npm run check:evidence` | Exit 0; `valid: true`, 18 families, 1 Linux obligation, 16 acceptance, 7 gates, 8 exclusions and 25 evidence records. |
| `npm run test:tooling` | Exit 0; 219 tests passed, 0 failed. |

## Scope

Files changed for this evidence task:

- `scripts/check-evidence.test.mjs` (M4 policy assertions; M3 policy function
  generalized)
- `docs/evidence/register.json` (two M4 rows)
- `docs/evidence/README.md` (M4 section)
- `docs/evidence/reports/m4-materialization.md` (this report)
