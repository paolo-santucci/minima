# Proof of concept (0.1)

## Implementation

- EPUB preflight: file type, ZIP limits, duplicate paths, unsupported protection. The PoC conservatively rejects all encryption.xml files, including harmless font obfuscation.
- Foliate engine pinned to 78914aef4466eb960965702401634c2cb348e9b1; installed from upstream by scripts/prepare-foliate.mjs. PDF intentionally disabled; ZIP/fflate bundled via npm. Upstream MIT license retained.
- Real EPUB library, SHA-256 deduplication, IndexedDB persistence of publication bytes (ArrayBuffer, with legacy Blob read support) and separate reading state. This is a spike, not the planned SQLite implementation.
- Paged navigation, CFI resume, table of contents, transient controls, highlights with CFI and notes, light/dark theme.
- Remaining time uses words from visible range start to the end of the current spine section at 225 wpm. Spine sections may differ from semantic TOC chapters; adaptive measurement remains future work.
- Markdown snapshot export by browser download (portable filenames with underscores); stable IDs and reading order. No direct vault write or merge yet. Do not overwrite an Obsidian note containing manual edits.
- Script loading blocked via upstream hooks, active markup removed, application CSP denies blob scripts and external network; HTML/XHTML publications receive their own restrictive CSP. Browser tests check script removal, event handler removal, and absence of external tracking requests. This is defense in depth, not a security audit. Use trusted books only until cross-platform isolation is verified.
- CI tests browser and WebKit, plus native Linux compile check. Mobile WebViews, native file saving, selection gestures and secure storage require physical device validation.

## Run

Node 22, Git, npm; Rust and platform dependencies for native shell.

    npm install
    npm run check
    npm test
    npm run dev
    npm run tauri -- dev

For browser tests: npx playwright install --with-deps chromium webkit; npx playwright test.

## Remaining spikes

Dropbox OAuth PKCE and live WebDAV/Dropbox validation (see [sync probes](sync-probes.md)), Obsidian native export, SQLite migration, semantic chapter boundaries and adaptive speed, mobile deployment and DRM contract feasibility. No cloud account or provider credentials configured by this PoC.

