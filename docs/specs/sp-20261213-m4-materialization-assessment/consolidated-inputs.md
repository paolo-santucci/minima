# M4 consolidated assessment inputs

Parent: [Milestone 4](../../plans/lp-20261212-implement-minima-specification-plan.md#milestone-4--materialization-conflicts-and-content-lifecycle), FR-13–FR-17, criteria MC-01–MC-03. Assessed baseline: `main` at `933f4fe`. Static, read-only assessment of five modules; no code was executed and no live provider was contacted.

## Spec Inputs

- **Strong foundations to reuse.** Pure projections that preserve unseen edits; exact reviewed-head matching for books; native IMMEDIATE transactions that recheck revision, outbox and expected state and remove their own echo; migration-aware shared reader gate; device-scoped progress that never resolves automatically.
- **Blocking contract decisions (must be settled in the spec):**
  1. Content availability must become explicit durable state, independent of metadata presence and causal status. Today a catalog row implies local bytes, so eviction is impossible without change.
  2. Eviction needs authoritative recoverability evidence; "no pending outbox" is not proof a verified remote copy exists, and local-only bytes must never be discardable.
  3. Redownload must be a distinct guarded transition; the initial-download path deliberately refuses previously observed absences, and clearing observations is not acceptable.
  4. Global removal must be a separate confirmed tombstone action, distinct from cache eviction and from the multi-head conflict resolver, preserving annotations and progress and never deleting remote objects.
  5. Annotation review needs its own persistence contract, and provenance must be defined from existing causal facts or an explicit versioned protocol change.
  6. Remote resume needs a guarded field-level adoption that validates the locator against the publication, preserves local pace and other-device history, and states whether adoption creates an intentional local progress operation.
  7. FR-13 transaction granularity must be decided: book and highlight application are currently separate transactions.
- **Safety boundaries to preserve.** No implicit position choice by clock, arrival order or distance; stale reviews require fresh confirmation and never auto-retry; the in-process reader gate is not cross-process protection; SQLite CAS stays authoritative; typed sanitized errors stay at native boundaries; BLOBs stay out of catalog reads.
- **Contract surfaces to extend.** `SyncStorage`/`native-repository.ts`, native sync-store commands and schema migration, catalog availability and presentation, foreground outcome contract (`application: 'not-applied'` must evolve), and App-owned composition above the library/reader branch.
- **UI constraints.** `docs/canon` is absent; reuse existing `style.css` and named-section patterns. Lifecycle controls must sit outside the whole-row open button. Catalog review needs the settings-style focus entry/return and Escape dismissal.
- **Evidence discipline.** Deterministic Vitest/Rust/browser tests only. Installed-runtime, mobile and live-provider acceptance remain with M6; no M4 claim may assert them.
- **Test baseline.** 37 materialization/journal tests, 15 sync-store, 3 reading-store, 3 library-store, plus catalog/availability/publication/selected-book suites and 5 catalog-conflict, 11 foreground-sync, 2 reader browser tests. None were executed during assessment.

## Cross-module concerns

- The availability change spans TypeScript presentation, the native catalog contract and migration; all three must move together or the UI will keep treating metadata as bytes.
- Eviction and redownload touch the same native guard set as download, so they must not be implemented by relaxing the existing observation checks.
- Annotation review and remote resume both need new native transactions; implementing either in TypeScript alone would bypass the CAS and echo guarantees.
- Foreground status currently cannot report partial application; adding M4 actions without extending it would misreport results.
- The catalog's focus lifecycle gap and the reader-transition tests are coupled: opening a book must not cancel or corrupt an in-flight review or adoption.

## Module reviews

- [Materialization and projection](materialization-review.md)
- [Catalog and content lifecycle](catalog-review.md)
- [Native stores](native-store-review.md)
- [UI and library surfaces](ui-review.md)
- [Reading position](reading-review.md)
