# Roadmap

1. Spikes: EPUB rendering, selection/CFI and security isolation (browser and Linux CI passed); Dropbox OAuth; WebDAV concurrency; Obsidian export on each OS; DRM licensing feasibility.
2. Reading core: SQLite, library and adaptive semantic chapter reading time.
3. Highlights and safe Markdown/Obsidian merge/export.
4. Offline sync, conflicts, selective downloads.
5. MVP: Linux, Android and iOS validation and packaging.
6. Readium LCP, then Adobe DRM if feasible.

Current status: EPUB PoC passed browser and Linux CI; Reading Core started with adaptive pace and native SQLite library and reading state; semantic chapter boundaries and typography are implemented, pending CI and real-device validation. Mobile and cloud validation remain open. See [PoC](poc.md).

Obsidian integration started: managed Markdown export, conservative conflict detection, browser update copy and desktop file dialog; see [Obsidian](obsidian.md). CI and native runtime validation pending.

Sync v0.4 started: causal operation journal, conditional reconciliation engine, Dropbox and WebDAV adapter contracts. See [Synchronization](sync.md). Production integration, credentials and EPUB transfer remain open.
