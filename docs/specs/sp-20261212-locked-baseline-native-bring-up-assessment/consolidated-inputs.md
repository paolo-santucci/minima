# M1 consolidated assessment

**Assessed revision:** `60eca289b480d88ba0f8c3fdc6ca11f464786148`. [CI 48957737097](https://github.com/paolo-santucci/minima/actions/runs/48957737097) passed browser/frontend and Linux Rust library checks. No installed lane ran.

## Spec Inputs

1. **Evidence register:** Build a durable JSON register and a focused validator covering the full family inventory, AC-01–16 and G1–G7, with artifact, tested commit, tier, runtime and provider attribution. Record reached paths from inspected code and distinguish browser simulated IPC, Linux library results, real native smoke and release evidence. Initially all release gates remain open.
2. **Locked baseline:** Review and track the candidate `package-lock.json` and `src-tauri/Cargo.lock`; consume them in `npm ci` and locked Cargo commands in CI, container and release workflows. Verify how mobile child Cargo processes get lock enforcement. Provide explicit, validated source for Foliate at `78914aef4466eb960965702401634c2cb348e9b1`, preserving substitutions and license. Never silently fetch on invalid supplied input. Update the image build context, path filters, seed/bootstrap/smoke commands and docs, preserving the common submodule gitlink.
3. **Native lanes:** Use the same native app ID, SQLite and real typed IPC. Establish reproducible Android debug and iOS simulator scaffold/build/launch lanes and one proposed Fedora x86_64 Flatpak. Exercise isolated fixture import/open/persistence on installed runtimes and require verifiable native evidence. Separate runnable lane delivery and local limits from actual target smoke; a skipped or unavailable target cannot satisfy MC-03.
4. **Constraints:** Owner controls SDK licences, release matrix, signing, providers and distribution. Current checkout has no Android JDK/SDK/emulator, Xcode or Flatpak builder. Do not broaden privileges, add public test APIs, or activate provider access to obtain smoke results. M5/M6 own broader acceptance.
5. **Verification baseline:** `minima-smoke-test --full` passed 67 checks, including Svelte check, 152 units, Vite build, 12 Chromium/WebKit E2E and 22 Linux Rust library tests. A scratch `npm ci` fetched the exact Foliate pin and reported no audit findings. Locked Cargo fetch succeeded for the candidate Android, iOS simulator and Linux triples; this is dependency resolution evidence only. `cargo fmt --check` reproduced unrelated existing differences, and Clippy completed with five existing warnings. Keep publication isolation fixture work defensive and distinct from installed runtime proof.

<details>
<summary>Module assessments</summary>

- [Build reproducibility](build-review.md)
- [Native smoke](native-review.md)
- [Evidence traceability](evidence-review.md)

</details>
