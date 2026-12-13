# M3 foreground synchronization verification

TASK-17 verified the M3 foreground synchronization increment on 2026-12-13
against the local verified code commit
`1da5badd4fbdc204245cd3dda6d73126917e7a72` (`feat(sync): add manual foreground
synchronization`, 40 files). The commit was supplied by the orchestrator after
infra-ops confirmation on `feature/m3-sync`; it is not a release or a pushed
CI tip. The worktree also contains unrelated unstaged formatting in four
pre-existing Rust files. Those edits are not part of this verification, are not
folded into the evidence change, and are not used to claim a formatting pass.

This report records deterministic Linux library and browser-simulation
execution only. No installed application, Tauri WebView, mobile device,
Secret Service session, Flatpak sandbox or live provider was exercised.

## Test-first evidence policy

`scripts/check-evidence.test.mjs` gained two M3 policy tests before the register
rows existed. The first run of `node --test scripts/check-evidence.test.mjs`
produced 10 tests with 9 passing and 1 failing:

```
not ok 9 - 9: M3 foreground evidence uses allowed tiers, real commit and reached paths
error: 'the register must record at least one M3 observation'
```

Test 10 (a synthetic `verified-release` M3 record fails the policy) passed
because it asserts the policy directly. After the rows and this report were
added, the full tooling suite passed 212 tests with 0 failures, including both
M3 tests. The policy allows only `landed-component` and `product-wiring` for
`m3-` rows, requires `provider: "n/a"`, a 40-hex commit and a non-empty reached
path, and rejects `verified-release`, `release`, native-smoke objects and
installed-smoke environments.

## Commands and observed results

All commands ran from the repository root, sequentially. Playwright ran only
after the production build finished; it was not concurrent with `npm run build`.

| Check | Command | Observed result |
|---|---|---|
| Svelte and TypeScript | `npm run check` | Exit 0; "svelte-check found 0 errors and 0 warnings" (2 s). |
| Frontend units | `npm test` | Exit 0; 31 test files, 281 tests passed (1.15 s test time, about 2 s wall). |
| Production build | `npm run build` | Exit 0; Vite 6.4.6 transformed 215 modules and wrote `dist/` (about 1 s). |
| Browser E2E | `npx playwright test --workers=2` | Exit 0; 70 tests passed in 20.0 s across Chromium and WebKit, including `foreground-sync.spec.ts`, `sync-settings.spec.ts`, `reader.spec.ts` and `catalog-conflict.spec.ts`. |
| Tooling and evidence policy | `npm run test:tooling` | Exit 0; 212 tests passed, including the two M3 assertions. |
| Evidence register | `npm run check:evidence` | Exit 0; `valid: true`, 18 families, 1 Linux obligation, 16 acceptance, 7 gates, 8 exclusions and 23 evidence records. |
| Rust library | `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib` | Exit 0; 268 tests passed, 0 failed, in 2.73 s. |
| Scoped Rust format | `rustfmt --edition 2021 --config skip_children=true --check` on each changed Rust file | Exit 0 and 0 diff sections for `sync_auth.rs`, `lib.rs`, `sync_foreground.rs`, `sync_http.rs`, `sync_provider.rs`, `sync_secret.rs` and `sync_store.rs`. |
| Clippy (optional observation) | `cargo clippy --locked --manifest-path src-tauri/Cargo.toml --lib` | Exit 0; 20 non-fatal warnings. Clippy is not a new CI gate and no warning was suppressed or fixed for this evidence task. |

Toolchain observed: Ubuntu 24.04.5 LTS x86_64, Node.js 22.24.0, npm 10.9.9,
Rust/Cargo 1.100.1, Playwright 1.66.0 with Chromium revision 1259 and WebKit
revision 2405. No tool version is inferred from the verified commit.

## Formatting baseline debt (reported, not cleaned)

The plan baseline records **80 pre-existing whole-tree rustfmt difference
sections** at `c74b098`. Re-measuring an archived checkout of that baseline
reproduced 80: 52 in `sync_store.rs` and 28 spread over `book_conflict.rs`
(2), `library_store.rs` (10), `obsidian_file.rs` (7) and `reading_store.rs`
(9). The TASK-05 plan note records **47 remaining `sync_store.rs` hunks** after
its scoped formatting; that historical figure is not reproduced at the verified
commit.

At `1da5bad` the whole-tree check reports **28 difference sections**, all in
the same four unchanged files; `sync_store.rs` is clean. The four files also
carry unrelated unstaged reformatting in this worktree, so the current
whole-tree invocation returns 0. That local tree state is not evidence, was not
created by TASK-17 and is not folded into the evidence change. No formatting
debt was cleaned, no formatter configuration changed, and only the seven
milestone-changed Rust files were verified scoped-clean. Whole-tree
`cargo fmt --check` is not claimed green for the verified commit.

## Register rows and what they prove

Both M3 rows are bound to `1da5bad…`, use `provider: "n/a"`, repeat no secret
material and carry a reached path.

| Evidence ID | Environment | Tier | What was executed |
|---|---|---|---|
| `m3-native-foreground-ticket` | `linux-library` | `landed-component` | The locked Rust library suite compiled and executed `sync_foreground.rs` through `lib.rs` and the native composition tests; the row's artifact digest is `sha256` of `src-tauri/src/sync_foreground.rs` at the verified commit. |
| `m3-foreground-session-wiring` | `browser-simulation` | `product-wiring` | Vitest, the production web build and 70 Playwright Chromium/WebKit tests covered the App-owned session, foreground status and settings. Browser tests use both local-only preview and strict mocked native IPC. The artifact is this textual report. |

What the rows do **not** prove:

- No installed Linux, Android, iOS or Flatpak application was built, launched or
  exercised; no installed native smoke exists.
- No Tauri WebView, real native IPC runtime or real provider request executed in
  the browser row; the local-only preview invokes no synchronization command.
- The Rust library row is component evidence only. It does not exercise a live
  Secret Service round trip, a real credential, a loopback provider run against
  a live account or a mobile platform.
- No Dropbox or WebDAV provider was contacted. Both rows record `n/a` because no
  real provider was exercised.
- No `verified-release` evidence exists for M3.

The installed-smoke criterion M1 MC-03, the live-probe clause of M2 MC-03 and
the release gates `G1`–`G7` stay open. These rows support the M3 implementation
criteria; they do not satisfy M6 acceptance.

## Historical taxonomy note

The earlier M2 rows and their README notes retain the taxonomy observed at their
own commits, including the then-current 25-code `SyncErrorCode` contract. That
is historical wording, not a statement about `1da5bad`. At the M3 commit the
closed union is 28 codes (`SYNC_ERROR_CODES` in
`src/lib/sync/provider-session.ts`, described in the error section of
`docs/sync.md`). The M3 rows do not retroactively rewrite M2 evidence.

## Scope

Files changed for this evidence task:

- `scripts/check-evidence.test.mjs` (M3 policy assertions only)
- `docs/evidence/register.json` (two M3 rows)
- `docs/evidence/README.md` (M3 summary and taxonomy clarification)
- `docs/evidence/reports/m3-foreground-sync.md` (this report)

No production source, test outside the evidence tooling test, plan state, Git
metadata, CI workflow or live provider was touched.
