# Consolidated assessment inputs: library grid (slice 1)

Sources: `library-data-review.md`, `ui-shell-review.md` (same folder; read them for detail and line numbers). Static review only, at da419e4.

## Cross-module findings, deduplicated

1. **Metadata has no read path.** Extend the `list_library` reply (no new command). Use a separate read type; never widen `BookMetadata` (import payload, journal value, compare-and-swap row). Decode optional fields per field; a bad value becomes null. `library_store.rs` test forbids "data"/"blob" in the SELECT.
2. **Metadata is filled only at app mount.** Imported, synced and downloaded books stay unfilled until restart; backfill skips leased books. Needs a single-flight "fill then re-list" owner (mount, reader close, refresh), with a queued trigger and a stale-result guard on `books`.
3. **Unfilled rows fall back** to plain title and author (also the browser preview). `published` starting `0101` is Calibre's "no date" and maps to null.
4. **Full-screen folder would hide** resume review and lifecycle confirmation rendered at the bottom of `.library`. Keep the library mounted and inert; render those flows in the top surface.
5. **No sheet, Escape or layer pattern** exists for the library. Add one `Sheet` component (native dialog), with focus return.
6. **Book actions menu defects** that folders would copy: swallowed tap after long press, no Escape or outside dismiss, overflow from the third column. Extract one `BookCard` and fix there.
7. **Focus restore and existing e2e selectors** assume one flat shelf. Keep one outer list named "Library".
8. **App.svelte is 1503 lines**: new presentation components and pure modules, state and callbacks stay in App.
9. After a catalog conflict resolve, re-list instead of splicing a four-field record.

## Open points for the spec
- Italian for "Unknown author", "Unknown year", "N books", "Back" is not in bible §10.
- The folder mockup shows author/count subtitle and "Book N · year" captions beyond bible §6.6 (assessor recommends keeping these, dropping the footnote).
- Evicted books are not listed, so eviction can dissolve a folder in this slice.
- Sort keys come from the EPUB and can differ from a synced or renamed displayed title.

## Spec Inputs
Use the "## Spec Inputs" section of both reports; together they are the unified list (affected files, patterns, integration constraints, tech debt order, test baseline). Implementation order: data path (read type, mapper, refresh), BookCard and Sheet primitives, then grid, View sheet and folder screen.
