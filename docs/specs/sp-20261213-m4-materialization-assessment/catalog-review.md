# M4 catalog and content lifecycle assessment

Read-only pre-implementation review of `remote-catalog.ts`, `catalog-availability.ts`, `book-conflict.ts`, `publications.ts`, `selected-book.ts` and their tests.

## Contracts to preserve

- `remote-catalog.ts` presents every book head; `live`, `conflict` and `tombstone` describe causal history, never verified object availability.
- `catalog-availability.ts` adds independent presence (`native`, `legacy-candidate`, `absent`). A legacy key is a candidate, not verified bytes; an observed operation is not evidence bytes remain local.
- Pending local capture defers listing; storage failures propagate instead of granting download permission.
- Selection binds book identity, displayed revision and head; the repository rejects mismatch or pending capture before fetching and verifies bytes before insertion. Native insertion checks revision, empty outbox, expected catalog state and causal transition in one immediate transaction.
- `selected-book.ts` holds the shared reader lease through migration, download and persistence, releasing in `finally`.
- `book-conflict.ts` compares the complete reviewed head set, refuses incomplete or stale choices and caps parents at 128; the repository enforces revision.
- Rejected reviews require fresh review; no automatic retry.

## Findings

1. **Local row presence cannot represent evicted content.** A native metadata row implies local availability and `books.data` is `BLOB NOT NULL`; deleting the row would conflate content removal with identity removal. Introduce an explicit versioned migration, expose content availability separately in the catalog contract, derive download eligibility from byte presence, and protect local-only bytes through a native recoverability check.
2. **Redownload is deliberately blocked at presentation, projection and native insertion.** Removing only the UI restriction cannot enable it; clearing observations would discard causal context. Add a distinct explicit restoration operation bound to current review/revision and expected content absence, preserving metadata, annotations, progress and observation history, rechecking outbox, reader ownership and concurrent restoration atomically.
3. **Selective download has primitives but no reached action.** Download selections are optional at orchestration and repository entry; no Svelte caller composes them. Compose a deliberate application-owned action, refresh stale reviews rather than retrying, refresh the library after commit, and prove offline reopen from native bytes.
4. **Global removal is not a complete lifecycle operation.** The planner can represent a selected tombstone and the repository supports remote-only deletion intent, but ordinary local/live book removal is refused. Implement a separate confirmed action with exact reviewed parents, revision/local-state/outbox guards and durable journal publication; preserve highlights and progress; never delete remote objects.
5. **Remote reading positions are stored but neither listed nor explicitly adopted.** Progress is device-scoped, but the catalog exposes book heads only, and validation accepts bounded CFI text without proving it resolves. Add a focused position-review contract with device/session provenance and operation identity, validate the locator through the reading engine, guard adoption against current state and revision, preserve pace and other-device history.
6. **Annotation review needs its own contract.** Existing review types are book-specific; highlight projection defers conflicts without exposing alternatives. Create a focused annotation-review module and native guarded operation covering exact reviewed heads, current state, observation updates and echo suppression.

## Suggestions

- Expose explicit applied/unchanged/deferred outcomes; a deferred projection must never be reported as applied, and `null` must not conflate stale selection, pending capture, unavailable capability and contention.
- Name the shared 128-parent bound once in the domain and keep revision checks, lease acquisition and transaction ordering visible at their callers.

## Spec Inputs

- Make content availability an explicit persisted native contract independent of causal status and metadata presence.
- Specify separate operations for first download, restoration, eviction and confirmed global removal.
- Require revision/head-bound production selections; preserve observations during eviction and restoration.
- Define cancellation, contention, unavailable capability and stale-review outcomes without reporting deferred work as applied.
- Define annotation provenance and explicit remote-position adoption, including locator validity and unchanged local pace.
- Resolve user-facing retained-byte rules without adding remote-object garbage collection.
- Test additions: upgrade migration with existing data and rollback; eviction → restart → redownload → offline reopen; refusal to evict the only recoverable copy; controlled journal/outbox change during download; cancellation and disconnect before commit; confirmed global removal with no remote DELETE; annotation review; remote-position selection with invalid CFI and unchanged pace; deferred projections never reported as applied.
