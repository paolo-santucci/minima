# Foreground coordinator review

Baseline: `c74b098`, M3 FR-10/11/12/25. Static review; no live calls.

## Spec Inputs

- `src/lib/sync/coordinator.ts` has a per-instance single-flight guard only. Hold one application-owned run promise and its cancellation signal per library until outstanding work settles. Do not construct it in a panel callback on each click.
- One bounded `capture(128)` is currently followed by a deferred outcome if more work remains. Drain bounded batches with foreground progress and cancellation checkpoints and a finite per-action budget under continuing writes. Until capture drains, keep provider I/O untouched. Distinguish pending snapshots from captured but unproven publication.
- `engine.ts`, `persistent.ts` and `publications.ts` already provide durable merge before publication, sequence-specific acknowledgement and retry bounds. Keep immutable preparation mandatory at the reached production composition and check cancellation between commits, reads, object operations and CAS attempts. Reconcile on retry if a write may already have reached the provider.
- `provider-session.ts` and `native-http.ts` need authoritative acquisition after restart and safe cancellation/settlement. An old generation or response cannot report success after replacement.
- Journal convergence, newly referenced object preparation and applied reader state are separate outcomes. M3 does not check all previously referenced objects or apply reader state. Record only completed destination-scoped journal success. Sanitize foreground error channels rather than reusing the authorization cancellation text.
- Reuse existing four coordinator and seven engine tests, persistence-restart checks, publication validation, provider conditional adapter tests and native preview/header-free routing tests. Add controlled overlap, batch budget, preparation ordering, stale callback, partial-commit cancellation and restart/retry integration tests.
