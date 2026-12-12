# M1 assessment: reproducible build

- Both lockfiles exist in the checkout but are untracked at `60eca28`. The npm lock resolves to the public registry and all 133 resolved packages carry integrity data. The Cargo lock uses the crates.io index. Candidate npm API/CLI and Rust Tauri package versions are 2.13.0.
- CI uses `npm install` and unrestricted Cargo resolution. The container excludes both locks from the build context, seeds against manifests alone, and does not trigger image validation on lock-only changes. Its pinned common Cargo seed script already accepts `--locked`; the project owns selecting that flag.
- Foliate already fetches a full commit SHA. Package builds lack a supplied-source input and reuse trusts `.minima-revision` alone. Preserve the same pin, ZIP substitutions and fail-closed PDF stub.
- Candidate for explicit package source: the [GitHub commit archive](https://codeload.github.com/johnfactotum/foliate-js/tar.gz/78914aef4466eb960965702401634c2cb348e9b1) returned SHA-256 `4878cd5f04073af5046ea543da73a963a7f9e1a4b30ddc63ac86cea5adf02f38` on 2026-12-12 and contained the license and engine entry points. A supplied archive can be verified before extraction, including when a package runtime has no network access.
- Container Node/Rust and runner images advance independently of application locks. Record exact observed versions and image identity where available; do not describe dependency locking as bit-for-bit reproducible toolchains.

## Spec Inputs

- Use `npm ci` for a clean dependency install and Cargo `--locked` for direct fetch, build and test commands. Verify the argument route for mobile child Cargo processes separately. Warm caches are an optimization; both lockfiles must remain authoritative in clean CI, container and release paths.
- Keep documented Foliate source preparation and package inputs explicit with no fallback fetch when a supplied source is invalid. Add deterministic tests for mismatched revision, required substitutions, and bounded failure and reuse behavior.
- Include the locks in `.dockerignore` and image workflow filters; read the actual pinned `container/common/RULES.md`. Update `CONTAINER.md`, the README and development commands without altering the submodule.
- Preserve the existing frontend and Rust checks. Rust formatting already fails on shared source files at the baseline; do not attribute that to M1 build inputs.
