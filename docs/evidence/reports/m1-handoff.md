# M1 handoff

## Review checklist

- [x] Evidence register validates: 50 obligations, 7 evidence records, and all `G1`–`G7` open. Browser, Linux library, source-reviewed wiring, unbundled Linux startup, and blocked target observations remain distinct.
- [x] Application ID `com.paolosantucci.minima`, SQLite schema, typed IPC and desktop-only dialog initialization are unchanged. Static scope review found no new product or smoke IPC.
- [x] The lane commands build with embedded frontend assets and use the existing application for smoke. Package content and installed IPC must still be inspected on the target runtimes.
- [x] The shared `container/common` submodule is unchanged at `0d76d46ce40773790769c8c3f95123bd2c941305`.
- [x] Local builds, baseline CI and installed-runtime limits are recorded separately.

The boundary review found a missing Foliate source in Flatpak staging. The adapter now copies the explicit local archive read-only into the manifest's expected location and stops before the builder if the copy fails. The fake builder verifies the staged bytes. All 175 tooling tests, the evidence validator, Bash syntax and source-following ShellCheck passed after the repair.

The first published commit reproduced two host assumptions locally invisible: a documentation link into an uninitialised submodule and a `/bin/java` fallback. Both are fixed. [CI run 48993754574](https://github.com/paolo-santucci/minima/actions/runs/48993754574) passed on `a2b134fa88e03d8c4a27aa478067afcdaa320fd5`, including the locked frontend install, evidence validation, tooling tests and the locked Linux Rust library job.

## Transition criteria

| Criterion | Status | Evidence and remaining work |
|---|---|---|
| MC-01 — Evidence register | Met | The [register](../register.json) records the assessed revision, automated job scopes, reached catalog wiring and unverified gates, with `AC-01`–`AC-16` and `G1`–`G7` traceable. |
| MC-02 — Reviewed locks and pinned source | Met | [Local verification](m1-local-verification.md) covers the locked clean install and builds. [CI run 48993754574](https://github.com/paolo-santucci/minima/actions/runs/48993754574) proves the clean-checkout locked frontend and Linux Rust paths, and [Container image run 48992069830](https://github.com/paolo-santucci/minima/actions/runs/48992069830) proves the image build plus bootstrap with the verified archive and locked crates. The container inputs are unchanged since that run; the documented release command was verified locally. Mobile child-Cargo lock propagation remains source-traced only, which is an FR-07 item, not this criterion. |
| MC-03 — Android, iOS and Flatpak installed smoke | Open | The adapters and provisional Flatpak manifest exist. The mobile scaffolds are not generated or committed. No installed lane has completed launch, local library and real IPC smoke on its intended runtime. |

## Prepared-host prerequisites

- **Android:** JDK, Android SDK 37, build-tools 36.0.0, NDK `29.0.13846066`, owner-accepted SDK licences, `x86_64-linux-android` Rust target, disposable booted x86_64 emulator and operator.
- **iOS:** Apple Silicon macOS with Xcode and compatible simulator runtime, first-launch setup and licence acceptance, XcodeGen, CocoaPods, `aarch64-apple-ios-sim` Rust target, selected disposable simulator and operator.
- **Flatpak:** prepared Fedora x86_64 host, Flatpak and Flatpak Builder, candidate GNOME Platform/SDK 51 with compatible Node/Rust extensions, staged offline inputs, document portal and disposable profile. The release target requires owner confirmation.

Run the [same manual smoke](../../native-smoke.md) on all three platforms. Record the exact tested commit, package digest, target runtime and real IPC evidence, then repeat this boundary review. Signed physical devices, Flatpak upgrade acceptance and live providers remain out of M1.
