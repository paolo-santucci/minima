# Reading Core (v0.2 in development)

## Adaptive reading pace

The per-book estimate begins at 225 wpm or a saved valid speed. A deliberate forward turn within the same spine section can contribute a sample: 30–1200 words, 8–180 seconds, 60–800 wpm. The estimate uses an exponential moving average with weight 0.2. Reverse turns, jumps, section changes and invalid samples do not teach the estimate; menus, selection, blur, visibility changes and theme changes reset the current sample. Swipe learning is deferred. This is a conservative heuristic, not precise measurement of attention.

Remaining time is still measured to the end of the current spine section. Semantic TOC chapters and accurate multilingual word segmentation are later work.

## Native reading state

Tauri stores reading state in app data/minima.sqlite3 using bundled SQLite, typed commands and parameterized queries. Only the book fingerprint is used as a key; no user-supplied path or arbitrary SQL is exposed. Browser preview uses IndexedDB. The service lazily migrates a legacy state when the native row is absent; the insert is conditional and returns the canonical row. Legacy data is not deleted. A native failure is reported rather than silently switching stores.

Native library metadata and immutable EPUB bytes now use SQLite as well. Catalog queries omit BLOBs; books are read on demand. Missing legacy catalog entries are imported conditionally, one at a time, and legacy data is retained. Browser preview continues to use IndexedDB. Native imports use bounded Base64 IPC (up to 50 MiB), with SHA-256 verified in Rust; native reads use binary IPC. Large-file streaming and on-device IPC validation remain open. The native database contains one JSON snapshot per book (CFI, highlights, notes and reading speed). Normalization and annotation-level sync records are future work. SQLite is local only; never synchronize the database file.

## Validation

Unit tests cover bounded pace samples, interruption, migration, canonical reads and error propagation. Rust unit tests cover the SQLite round trip, conditional import, book separation and validation. Browser E2E remains in CI. Native runtime IPC and migration of an existing device library still require an interactive smoke test on Linux and mobile. No claim is made that this increment has passed until its CI completes.
