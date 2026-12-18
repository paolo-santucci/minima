# Obsidian integration (v0.3 in development)

> **Approved target (owner decision, 2026-12-18), not yet implemented:** a vault folder granted once in Settings, note names from a title template, notes found by `minima_id` instead of the file name, note and quote templates with metadata placeholders, cover export, a book-map canvas (JSON Canvas 1.0) and single-quote export. See spec §9.3 and §9.5 (OBS-009 to OBS-015). The text below describes the current implementation.

Minima creates one Markdown note per publication fingerprint. Export filenames include the full SHA-256 identity to avoid collisions between editions; choose the same file on subsequent desktop exports. YAML metadata and the heading are created once. Highlight order follows the reading position, and each highlight has its own stable marker.

## Updating

- Export Markdown downloads a new managed note. It and Update Markdown copy are not offered where Save to vault is available: they deliver by browser download, which the native WebView does not handle.
- Update Markdown copy reads an existing .md selected by the user and downloads an updated copy. It never writes the original; inspect the result before replacing it.
- Save to vault opens the native desktop save dialog. Select the Markdown file in the Obsidian vault (the same file for future exports). A new file is created if absent. Existing notes are read, merged, checked for changes and replaced via a temporary file. The command accepts no arbitrary path from JavaScript; the dialog grants a one-use selection. Direct mobile vault writing is not implemented and the desktop-only control is hidden on mobile. File-copy updates require valid UTF-8 and preserve the original BOM and line endings outside the managed section.

Every export action resolves to a typed `ExportOutcome`: saved, unchanged, cancelled, denied, unavailable, refused or copy-made. When a native write is denied or unavailable, the outcome carries the merged note as a safe copy, which the user can download instead; the original file is never written by that path. Messages are fixed text and never contain a path, note text or marker.

Keep personal text, links, tags and custom frontmatter outside the minima-begin/minima-end section. The checksum detects edits inside the managed region and refuses the update; move manual edits outside it before retrying. Unknown/legacy notes and mismatched publication identities are refused. Legacy snapshots can be kept and their personal text copied outside the new managed section; no automatic destructive conversion. A removed highlight disappears only from an unchanged managed region. Existing note paths are not remembered.

The desktop file replacement detects changes between selection and the final check. It cannot provide an atomic compare-and-swap against an external writer during the tiny check/rename window; avoid simultaneous edits. No Obsidian plugin, account, network or URI handler is required. Native runtime and mobile export require device tests. Browser/Rust/domain tests are included, not yet validated at time of writing.
