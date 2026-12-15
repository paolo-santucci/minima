# Library and settings review

Baseline: `c74b098`, M3 FR-10/11/12/25. Static review; no live calls.

<!-- CANON ABSENT — no docs/canon/ui-design-bible.md found.
     Ask the project owner to establish the UI canon to enable compliance gating. -->

## Spec Inputs

- `src/App.svelte` owns reader lifetime and mounts `SyncSettings.svelte` only when the library is visible. Own foreground state above that branch; have views consume state and explicit actions. Keep the reader free of permanent sync UI and separate sync from the existing book-opening busy flag.
- The settings panel currently owns setup, discards successful provider handles and uses an authorization-only cancel command. Route lifecycle transitions through App-owned ordering and provide separate foreground cancellation. Closing the panel is not cancellation; preserve keyboard focus and status announcements.
- `SyncSettings.svelte` currently calls retained inactive rows “connected,” while `e2e/sync-settings.spec.ts` mocks disconnect by removing the row. Model the native retained inactive row; distinguish disabled, inactive, unverified and failed. Make switch explicit and disclose the new destination before consent.
- Show separate journal, content and applied-state outcomes, last completed journal success, required library sync state and fixed actionable reasons. Preserve browser preview and offline reading; keep M4 feature actions disabled. Never pass arbitrary `App.svelte` errors or provider rejection text to the sync surface.
- Preserve the local-only advisory catalog and any active conflict review; do not silently materialize or download based on a sync result.
- Preserve existing settings, catalog and reader coverage. Add deterministic App integration for duplicate actions, opening/closing the reader during sync, restart, stale completion after switch, independent outcomes, last-success semantics, redaction and local data retention. Keep mock commands strict.
