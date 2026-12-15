<!-- CANON ABSENT — no docs/canon/ui-design-bible.md found.
     Ask the project owner to establish the UI canon to enable compliance gating. -->

# M4 reading position assessment

Read-only pre-implementation review of the reading-state model, journal progress, native reading store and reader-session composition.

## Model

- One local `ReadingState` per publication (CFI, highlights, pace); SQLite stores one JSON snapshot per book, with no per-device progress table.
- Remote histories live in the journal, keyed by publication fingerprint plus device UUID, with nullable CFI, WPM and `readAt`. Parents must belong to the same entity, so multiple concurrent heads survive and no timestamp or CFI order resolves them.
- Adopting another device's position therefore cannot parent a new local-device progress operation; those are different entity keys.
- Merge does not advance observations. Capture emits progress only for the local device using its previously observed operation as parent. Progress deduplication compares CFI and WPM and ignores a changed `readAt`, so re-saving the same position does not refresh the journal timestamp.
- `readAt` is the snapshot capture time, not proof of reading activity; annotation-only writes can produce progress. Do not present timestamps as trusted ordered authority.

## Findings

1. **No explicit resume selection contract.** There is no reading-position review API. Add a focused pure progress-candidate module using validated heads that returns publication, journal revision, device ID, operation ID and the reviewed head sets, preserving multiple heads per device and excluding tombstones and unusable positions. Keep the current local position as the explicit keep/cancel outcome, and bind confirmation to the original selection.
2. **Ordinary state saves cannot safely apply a reviewed head.** `write_reading_state` is an unconditional whole-state upsert with no reviewed revision, expected state or selected-head guard. Introduce a dedicated typed adoption transaction comparing journal revision, reviewed candidate and head sets, canonical expected state and pending outbox; change only the CFI; preserve local WPM, highlights and unrelated observations; roll back state, observations and journal together; return adopted/deferred/invalid without automatic retry.
3. **Journal validation does not establish a valid publication location.** CFI validation accepts any bounded string, and the engine exposes navigation rather than validated positioning. Validate CFI syntax and resolve it against the locally available fingerprint-matched EPUB; reject unresolved targets without durable change; require explicit download rather than silently fetching. Do not treat a resolved `goTo()` promise as proof of successful positioning.
4. **Reader callbacks and queued saves can undo adoption.** Prefer an inactive-reader adoption flow before opening the book; hold the shared per-book gate across migration, validation and application; wait for queued saves to settle; re-read committed state on open; invalidate stale callbacks. Native CAS stays authoritative; the in-process gate is not cross-process protection.
5. **Remote WPM must not become local pace.** Copy only the locator. Preserve the existing pace algorithm (225 default, 60–800 bounds, EMA weight 0.2) and treat adoption as a jump that resets the sample rather than a forward reading sample.
6. **Migration must precede any absent-state adoption decision.** Resolve canonical state through `getPersisted()` under the gate, capture migration-staged outbox before presenting a revision-bound review, and use canonical pace or 225 only for genuine absence.

## Adoption semantics needing a decision

Copying a remote CFI into the local row and creating an intentional local-device progress operation are different actions. The recommended model: preserve the source operation, adopt only the CFI, retain local pace, then append exactly one intentional local-device operation atomically with reviewed same-device parents if the spec wants adoption to synchronize as this device's resume point, suppressing the state trigger's echo. Otherwise adoption stays local-only with later ordinary capture. Neither policy may erase unseen heads. The spec must state which applies and define timestamp and unchanged-CFI semantics.

## Spec Inputs

- Require explicit revision-bound selection; never infer preference from clock, arrival order or distance.
- Define valid CFI resolution, byte-availability prerequisites and malformed-target behaviour.
- Decide whether adoption emits one intentional local-device operation or remains local-only.
- Preserve remote history, local WPM, annotations, unseen heads and unrelated observations.
- Require migration-first canonical reads, shared reader exclusion and atomic native guards.
- A transient choice surface belongs in the library/open-book flow, showing distinguishable device identity without implying trusted ordering, with keep-local, choose-remote and cancel, and distinct invalid/unavailable/pending/active/stale outcomes.
- Test additions: candidate listing preserves all heads and never auto-selects; invalid or out-of-publication targets cannot mutate state; confirm/cancel/restart preserve pace, annotations and source history; stale revisions, changed heads, pending capture and concurrent saves defer without writes; adoption rollback and echo suppression; capture after adoption uses local-device parents; migration-before-adoption preserves legacy data; navigation resets sampling; UI preserves exact review identity; installed IPC and locator resolution remain separate acceptance levels.
