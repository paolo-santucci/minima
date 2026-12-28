# Reading Core (v0.2 in development)

## Adaptive reading pace

The per-book estimate begins at 225 wpm or a saved valid speed. A deliberate forward turn within the same spine section can contribute a sample: 30–1200 words, 8–180 seconds, 60–800 wpm. The estimate uses an exponential moving average with weight 0.2. Reverse turns, jumps, section changes and invalid samples do not teach the estimate; menus, selection, blur, visibility changes and appearance changes reset the current sample. Swipe learning is deferred, and so is learning from free scrolling in the Scroll layout, where only a turn by key or tap can teach. This is a conservative heuristic, not precise measurement of attention.

Remaining time uses every TOC entry, at any depth, as a chapter boundary, as the book map does, including fragment targets within XHTML and chapters spanning multiple linear spine sections. It falls back to the current section if an index is missing, invalid or cannot be parsed. A chapter nested in a linked part therefore ends at the next nested entry, not at the next part. Word counting separates block elements and ignores script/style; language-specific segmentation remains open. Detached documents are parsed on demand and section counts cached. Stale asynchronous estimates are ignored.

## Native reading state

Tauri stores reading state in app data/minima.sqlite3 using bundled SQLite, typed commands and parameterized queries. Only the book fingerprint is used as a key; no user-supplied path or arbitrary SQL is exposed. Browser preview uses IndexedDB. The native app never reads, imports or deletes IndexedDB data: a reading position, highlights or notes that exist only there are no longer shown by the native app, although they stay on disk untouched. A native failure is reported rather than silently switching stores.

Native library metadata and immutable EPUB bytes now use SQLite as well. Catalog queries omit BLOBs; books are read on demand. Books that exist only in IndexedDB are not listed by the native app; a book known to the sync journal but absent from the native catalog shows as "Not downloaded". Browser preview continues to use IndexedDB. Native imports use bounded Base64 IPC (up to 50 MiB), with SHA-256 verified in Rust; native reads use binary IPC. Large-file streaming and on-device IPC validation remain open. The native database contains one JSON snapshot per book (CFI, highlights, notes and reading speed). Normalization and annotation-level sync records are future work. SQLite is local only; never synchronize the database file.

## Resume from another device

On the native shell, opening a library book first builds a read-only review of the journaled positions. With several usable positions, the user keeps the local one or picks a device position. When this device has no position and exactly one usable position exists, from another device, that single remote position is offered once, without ranking or preselection. With a local position and one candidate, or with no usable position, no review is shown. Nothing is ranked or preselected, and a refused or deferred review opens the local position. The stored CFI is resolved offline against the local bytes before adoption.

Adoption changes only the CFI. Local pace is preserved, as are highlights and journal history, and no sync operation is appended immediately: the state change is staged, and a later capture records it as this device's own progress. Pace defaults to 225 words/minute only when reading state is absent from the native database. Reader saves on native go through the leased write, so they cannot overlap a materialization of the same book.

## Reader files and recovery

Importing a local EPUB resolves to a typed `ImportOutcome` (imported, duplicate, cancelled, refused with a code, or unavailable); expected refusals are not exceptions. A reading position that fails to save is a retained failed save with a retry: the newest position stays queued and the notice remains visible until it succeeds. When the saved locator cannot be resolved or verified against the local bytes, the locator fallback opens at the start of the book but preserves the original locator until the first deliberate navigation, so the engine's automatic start position cannot overwrite it. Native import also refuses an entry whose declared size disagrees with its data.

## Typography

Temporary controls expose serif/sans, text scale, line and paragraph spacing and page margins. Validated device-local preferences persist in localStorage; they are not synchronized. Settings use bounded CSS values and do not enter the permanent reading view. Publisher styles and fixed-layout EPUB may constrain the effect; test reflow and CFI preservation on real publications.

## Validation

Unit tests cover bounded pace samples, interruption, canonical reads and error propagation. Rust unit tests cover the SQLite round trip, conditional import, book separation and validation. Browser E2E covers the original reader flow plus a chapter spanning spine sections with an intra-section boundary and persistent typography. Native runtime IPC and a schema upgrade of an existing device library still require an interactive smoke test on Linux and mobile. No claim is made that this increment has passed until its CI completes.
