## Module: Platform integration, build, and release

**Path**: `src-tauri/`, `.github/workflows/`, `container/`  
**Agent**: code-reviewer

### Findings

- Tauri already exposes a shared mobile entry point, native SQLite initialization, typed commands and a desktop-only guarded Obsidian export. Neither mobile project is present; bundling is disabled, and `.gitignore` broadly excludes `src-tauri/gen/`. Establish which native project files to track as part of early platform bring-up.
- Mobile native vault writing explicitly reports unsupported. No platform credential integration is evidenced by the native composition or manifests. Native document access, cancellation, revoked permissions and secure storage need verification on iOS, Android and Linux.
- No Flatpak manifest, desktop entry or AppStream metadata exists. Approve one host/architecture (Fedora proposed), select the runtime/SDK and verify clean build, install, upgrade and retained data. Test portal-selected Markdown updates: the desktop strategy depends on creating a sibling temporary file and renaming it. Use a safe copy fallback where the grant does not support replacement. Validate provider callbacks, secure credential access and both providers inside the sandbox with least privilege.
- CI run 48957737097 covers browser E2E and Linux library tests, not an installed Tauri runtime. Add early native build/smoke lanes; preserve separate evidence for emulator/simulator, signed physical-device installation, installed Flatpak and authorized live providers.
- npm and Cargo lockfiles are untracked. Locking must reach CI, release builds and container cache inputs; the current postinstall fetches a pinned Foliate revision, so package builds need an explicit pinned source preparation path.

### Affected files

- `src-tauri/{Cargo.toml,tauri.conf.json,src/lib.rs,src/obsidian_file.rs}` — composition, native and sandbox file access.
- `.gitignore`, `.github/workflows/{ci,container}.yml`, `package-lock.json`, `src-tauri/Cargo.lock` — tracking and locked build verification.
- `.dockerignore`, `container/{Containerfile,bootstrap.sh}`, `scripts/prepare-foliate.mjs`, `CONTAINER.md`, `docs/development.md` — dependency inputs and reproducible tooling.
- New Flatpak manifest, desktop entry and AppStream metadata — packaging and sandbox policy.

### Risks

- Desktop browser WebKit provides no evidence for WKWebView or WebKitGTK lifecycle or publication isolation.
- Portal grants may not support guarded replacement; preserve existing file safety and avoid broad filesystem grants.
- macOS/Xcode, mobile devices, SDK licences, signing, live test folders and distribution approvals require owner-controlled access.

### Tech debt

- Unlocked dependency resolution, no installed-platform CI smoke, and an existing formatting-check failure reported separately from green CI.
- Reconcile setup, supported platforms and validation claims with actual artifacts. The development image is not an application package.
