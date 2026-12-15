<!-- CANON ABSENT — no docs/canon/ui-design-bible.md found.
     Ask the project owner to establish the UI canon to enable compliance gating. -->

# M4 UI and library surface assessment

Read-only pre-implementation review of `RemoteCatalog.svelte`, `SyncStatus.svelte`, `App.svelte`, `foreground-status.ts` and the catalog/foreground/reader browser specs.

## Current contracts

- `RemoteCatalog.svelte` injects load/resolve ports; `undefined` means unavailable runtime, `null` means pending capture, thrown errors produce fixed retry copy. Confirmation consumes the review before awaiting; stale review and contention receive distinct messages.
- Selections capture journal revision and exact head identifiers; displayed eligibility stays advisory (`catalog-availability.ts`).
- Presentation distinguishes "On this device", "Possible legacy copy", "Not downloaded" independently of live/conflict/tombstone status.
- `App.svelte` owns the reader gate and foreground sync above the library/reader branch; opening a book neither starts nor restarts synchronization.
- `SyncStatus.svelte` exposes nine states, three separate outcomes, configuration-scoped journal-only last success, and explicit start/cancel.

## Findings

1. **Availability currently conflates native presence with cached bytes.** A native catalog row means "On this device" and every library entry opens directly. Once metadata survives eviction, that is unsafe. Define content availability independently of metadata presence; render Open only for verified cached content, Download/Redownload for eligible absent content, explicit unavailable/deferred otherwise.
2. **Existing selection deliberately excludes previously observed absences**, so wiring the current download selector cannot support redownload. Specify a separately guarded redownload path that retains identity, observations, annotations and progress.
3. **Lifecycle actions need separate commands and confirmation semantics.** Reusing the live-metadata confirmation for eviction or global removal would hide materially different consequences. Offer distinct "Remove downloaded copy" and "Remove from synchronized library", explain local scope versus tombstone scope, confirm global removal explicitly, preserve annotations and progress, protect local-only bytes, and never delete remote objects.
4. **Annotation and resume review need their own focused contracts.** Metadata review has no annotation bodies or provenance, and the reader always starts at the local CFI. Compose focused review and resume surfaces through App-owned callbacks; bind confirmation to exact reviewed heads; offer "Keep local position" and explicit per-device choices; preserve pace and other-device history.
5. **Status must evolve with actual materialization results.** The current producer/view contract cannot represent applied, partially applied or deferred projection. Either keep journal-only status with separate materialization outcomes, or extend producer and view together. Never infer downloads or resolved conflicts from journal convergence.
6. **Catalog review has no explicit focus lifecycle.** Adopt the settings pattern: focus the named panel after `tick()`, restore the trigger on close, support Escape to dismiss an unconfirmed review, and focus a surviving row or result after refresh.

## Spec Inputs

- Define a metadata/content availability matrix, action eligibility and post-action refresh contract.
- Specify separate eviction, redownload and confirmed global-tombstone semantics, including local-only protection and restoration policy.
- Define exact-head annotation review, provenance fields and stale-review handling.
- Owner approval needed for resume/restoration rules; preserve local pace and independent device histories.
- Decide application-outcome reporting without weakening journal-only historical claims.
- Require explicit focus lifecycle and native/offline lifecycle regression evidence.
- Keep lifecycle controls outside the whole-row book-opening button; never nest interactive controls.
- Reuse existing `style.css` button, focus and status conventions; no invented canon.
- Test baseline: 5 catalog-conflict, 11 foreground-sync and 2 reader browser tests. M4 must add explicit-download, verified-download open/reopen, eviction/redownload, protected-content refusal, confirmed global deletion without remote deletion, annotation alternatives, resume choice, reader-gate deferral, and keyboard/focus coverage. Existing M3 tests forbid unsolicited materialization; revise only for approved M4 projection.
