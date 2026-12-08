# Requirements

## Confirmed

Linux, Android and iOS; minimal reader with only text and chapter time remaining; highlights and one Markdown file per book for Obsidian; Dropbox and WebDAV library sync; DRM-free MVP; subsequent Adobe DRM and Readium LCP.

## Proposed acceptance criteria

- Import EPUB 2/3, navigate chapters and restore reading position after restart and typography changes.
- Persist highlights with stable locators; export in reading order; repeat export without duplicates or erasing user edits.
- Offline reading of downloaded books; synchronize books, metadata, highlights, notes and progress.
- Merge independent edits, preserve conflicting annotations and deletion tombstones; distinguish local cache eviction and library deletion.
- Adaptive reading speed, excluding idle intervals and navigation jumps.
- Accessible temporary controls, keyboard navigation, typography and theme preferences.
- No required Minima account, telemetry or proprietary backend.

One active sync provider, Fedora reference and EPUB-first scope are proposed defaults.
