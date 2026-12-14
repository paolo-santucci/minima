# M4 materialization assessment

Read-only pre-implementation review of `materialization.ts`, `book-materialization.ts`, the projection/apply contracts in `persistent.ts`, and `journal.ts`, with their colocated tests.

## Invariants to preserve

- Heads are operations not superseded by explicit parents; local edits supersede only observed versions, and concurrent heads stay durable. Graph validation rejects missing or unrelated parents, cycles and conflicting identities.
- Book resolution requires the complete current head set including cardinality, a reviewed value and the displayed journal revision with no pending snapshots. Rejected reviews require fresh review.
- Highlight projection applies only under a sole live book head, only where each local value equals its previously observed value; ambiguous heads and divergent local values defer. Tombstones drop the materialized highlight but keep its causal operation and observation.
- Projection preserves local CFI and pace. Observations become durable only through a successful storage application.
- Native IMMEDIATE transactions recheck revision, empty outbox and expected row/state, persist observations with the change, and remove their trigger-generated echo before commit.
- The reader lease is in-process coordination; native revision, outbox and row comparisons stay authoritative across processes.

## Findings

1. **Annotation review has no persistence contract.** Concurrent annotation heads are deferred but there is no annotation equivalent of book resolution. Add a focused contract carrying journal revision, book and highlight identity, the complete reviewed head IDs and an explicit resolution value; native persistence must validate the exact causal append, compare expected state, update observations and suppress echo atomically, rejecting stale confirmation without retry.
2. **Annotation provenance needs a decision.** Highlight operations carry identity, parents and creation time but no editing-device identity or edit timestamp, so UUID ordering and `createdAt` cannot establish who edited when. Define which existing causal facts count as provenance; if device or time attribution is required, specify a versioned compatible protocol change rather than inferring it.
3. **Remote resume cannot reuse highlight application**, which deliberately rejects position changes. Add a separate explicit resume operation bound to the displayed progress operation and journal revision, validating the locator against the publication and comparing current local state under the reader lease, preserving pace and other-device history.
4. **Initial download is intentionally incompatible with eviction and redownload.** Observed absences defer, existing metadata means "already local", and eligibility requires no observation. Introduce content availability independent of metadata presence and a dedicated guarded redownload that preserves observations, annotations and progress. Never clear observations to make a download eligible.
5. **Global removal needs a distinct command and confirmation policy.** Current tombstones never authorize physical deletion, and the remote-only deletion resolver is not a general removal workflow. Eviction changes byte availability without a tombstone; global removal appends a tombstone against reviewed history, preserves annotations and progress, and never deletes provider objects.
6. **Test doubles do not prove native transactional guards.** The fake storage checks revision and pending state but not persisted state against `expected`. Strengthen it with persisted rows and expected-value comparison, and add read/commit races covering changed state, new outbox work, newly arrived heads and concurrent row creation.

## Suggestions

- Expose discriminated deferral reasons instead of `null`, which currently conflates unsupported capability with contention.
- Retain the 20,000-operation, 8 MiB and 128-parent bounds; define recoverable oversized-conflict behaviour rather than truncating reviewed heads.
- Extend the foreground outcome contract beyond `application: 'not-applied'` to report partial application and deferred entities separately.
- Provide one combined guarded native transaction if a single publication's metadata and reading state must commit together.

## Spec Inputs

- Affected files: the four assessed modules and their focused new counterparts, plus `storage.ts`, `inactive-highlights.ts`, `selected-book.ts`, `catalog-availability.ts`, `native-repository.ts`, native schema and commands, and the foreground outcome contract.
- Patterns: pure plans, explicit confirmation, complete reviewed-head equality, immutable history, revision and expected-state CAS, migration before absence decisions, one shared per-book lease, atomic observation updates and echo suppression.
- Contracts: no implicit position selection; preserve pace, other-device history and unseen edits; stale review requires fresh confirmation; metadata presence is not byte availability; eviction is not a tombstone; tombstones never authorize remote-object deletion.
- Decisions needed: annotation provenance representation; resume policy and invalid-locator behaviour; FR-13 transaction granularity; durable availability migration; local-only-byte protection; global-removal restoration rules.
- Test baseline: 37 statically inspected tests across materialization, book materialization, persistent repository and journal, none executed here. Add mixed projected/deferred annotations, exact annotation review, post-review head arrival, read/commit races, rollback, echo suppression, leased-reader deferral, explicit resume with pace preservation, and eviction/redownload/global-removal migration scenarios.
