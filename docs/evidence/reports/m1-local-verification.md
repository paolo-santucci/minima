# M1 local verification

The verification ran on 2026-12-12 against the M1 working tree based on `60eca289b480d88ba0f8c3fdc6ca11f464786148`. A fresh source copy excluded prior frontend outputs and personal tooling files. The Rust checks reused the local target cache. This is local evidence for the implementation under review; it is not CI, a new tested commit, or installed runtime acceptance.

| Check | Command and observed result |
|---|---|
| Worktree scope and locks | Git scope check confirmed the staged lockfiles and no application source change. SHA-256 remained `4dd4b7b02162db87a8194c3e2ac84fb0fdbc642f20cb088c8d477166c92f4dbe` for `package-lock.json` and `70e702a68d6baa0082053560156b02e6d7bf5e034734b55777385e7c710f88d8` for `src-tauri/Cargo.lock`. |
| Clean dependency installation | `MINIMA_FOLIATE_SOURCE=<verified local archive> npm ci` installed 74 packages and prepared the exact `78914aef4466eb960965702401634c2cb348e9b1` engine revision. The archive digest matches the [Foliate source report](foliate-source.md). Separate `npm ci --ignore-scripts` and `npm audit` succeeded; audit reported zero vulnerabilities. |
| Locked Cargo fetch | `cargo fetch --manifest-path src-tauri/Cargo.toml --locked` succeeded with an unchanged lock. |
| Frontend | `npm run check` reported 0 errors and 0 warnings; `npm test` passed 152 tests across 26 files; `npm run build` produced the production frontend. |
| Browser E2E | `npm run test:e2e` passed 12 tests: 6 Chromium and 6 WebKit, using the preinstalled Playwright browsers. |
| Linux Rust library | `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked` passed all 22 tests. |
| Unbundled Linux build | `npm run tauri -- build --debug --no-bundle -- --locked` succeeded. Verbose output recorded `cargo build --locked --bins --features tauri/custom-protocol`. The binary was not launched in this sweep. |
| M1 tooling and evidence | `npm run test:tooling` passed all 175 tests; `npm run check:evidence` validated 50 obligations and 7 evidence records. |
| Bash, ShellCheck and YAML | `bash -n` passed for each shell script. `shellcheck -x --source-path=container/common container/*.sh` and `shellcheck -x scripts/native/*.sh` passed. Plain ShellCheck without source following raised existing wrapper diagnostics. A YAML parser parsed all three workflows and the Flatpak manifest; their 30 shell `run` blocks passed syntax and ShellCheck. |
| Rust formatting baseline | `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` failed on 112 pre-existing diff hunks in 7 unchanged Rust files. Formatting debt is tracked separately. |
| Container image | No Docker/Podman was available locally. The remote [Container image run 48992069830](https://github.com/paolo-santucci/minima/actions/runs/48992069830) built the image from `51708218f0081d7bb4f2a5023374163b874df04b` and passed the image smoke and the bootstrap-plus-project smoke that performs the locked install from the verified archive. It did not launch a native application. |
| Installed native lanes | No JDK/Android SDK or emulator, Xcode or Flatpak tooling was available. No installed Android, iOS or Flatpak smoke was executed. See [the evidence register](../register.json) and [the M1 handoff](m1-handoff.md) for the blocked observations and prerequisites. |

Toolchain observed: Ubuntu 24.04.5 x86_64 userspace, Node.js 22.24.0, npm 10.9.9, Rust/Cargo 1.100.1, Tauri CLI 2.13.0, Playwright 1.66.0 (Chromium revision 1259, WebKit revision 2405), WebKitGTK 2.52.6, ShellCheck 0.9.0. The installed container image digest was unavailable locally. The app ID and real runtime behavior are not inferred from these tool versions.
