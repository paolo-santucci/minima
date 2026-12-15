# M4 native store assessment

Read-only pre-implementation assessment. Scope: `sync_store.rs`, `reading_store.rs`, `library_store.rs`, sync schema and migrations, and their tests.

## Summary

Existing stores give strong per-operation transaction, revision, state-comparison and echo-suppression foundations. M4 needs explicit content-presence storage, guarded eviction/redownload, annotation resolution and remote-position application. These are planned capabilities, not regressions in M3.

## Findings

1. **Catalog identity and cached content need separate durable representations.** Every native catalog row currently requires a BLOB, so "catalog row exists" means "publication is local". That cannot represent a retained remote-only identity after eviction. Introduce explicit content presence (preferably a fingerprint-keyed content table) with a transactional migration that keeps existing bytes and metadata. Extend catalog replies with availability without loading BLOBs.
2. **Existing insertion deliberately cannot implement redownload.** Download insertion accepts only an absent, previously unobserved identity. Reusing it would either reject redownload or weaken observed-absence protection. Add a distinct selected-content installation bound to the displayed revision/head, expected metadata and absent-content state; verify fingerprint and size, recheck guards after transfer, preserve observations and annotations when reinstalling the same head.
3. **Eviction needs an authoritative durable safety predicate.** There is no eviction command and no persisted proof that another verified copy exists. Define provider/configuration-scoped availability evidence and its invalidation. In one immediate transaction verify expected content/catalog state, pending-work policy and local-only-byte protection, then remove content only. Preserve identity, reading state and journal; generate no tombstone or echo.
4. **Global removal is not the existing deletion resolver.** The remote-only resolver requires catalog absence plus no book observation, and its validator requires 2–128 competing heads. It cannot express an ordinary confirmed removal of a single live head or of a local publication. Add a separate confirmation-bound tombstone operation using exact reviewed current heads and revision; preserve annotations and progress; leave provider objects untouched; specify retained local bytes and restoration.
5. **Annotation application is not an explicit conflict-resolution boundary.** Highlight application preserves journal contents and updates observations plus reading state, but cannot append a resolving operation, and does not verify supplied values against journal heads (that projection is upstream). Keep the projector contract, document validation ownership, and add an annotation-review transaction that validates selected payload, exact reviewed heads and a single authorized append, suppressing only its own echo.
6. **Reader leases protect application composition, not native commands or other processes.** Native materializers receive no lease; whole-state reader saves are unconditional, so a stale snapshot saved after remote application can overwrite it. Route every M4 mutation through the shared per-book gate, keep ownership through queued-save settlement and failures, and decide cross-process stale-save protection explicitly. Do not describe the frontend gate as a cross-process lock.
7. **Remote resume needs a dedicated guarded field-level operation.** Reading state stores one local CFI and pace, and highlight application forbids changing either. Accept explicit book/device/progress-head selection plus reviewed revision and expected local state; verify the selected progress operation and locator; update local CFI atomically while preserving highlights, local pace and other-device history. Decide whether it creates a current-device progress operation.
8. **Atomicity is per command, not across a combined projection.** Metadata and highlights commit separately, each advancing the journal revision. Resolve FR-13's transaction scope: if a reviewed projection spans both, provide one transaction that verifies every expected row and commits all observations together.
9. **Schema evolution must replace changed triggers explicitly.** Version 1 is a one-time outbox seed and `CREATE TRIGGER IF NOT EXISTS` will not update bodies. Implement versioned transactional migration, drop/recreate changed triggers, retain sequence monotonicity, avoid reseeding acknowledged rows, and test upgrade plus interrupted migration.
10. **Keep the M3 typed error contract and distinguish normal deferral.** Preserve boolean CAS compatibility or version new commands with discriminated outcomes (stale review, reader busy, pending capture, already-present). Use typed sanitized errors for new lifecycle operations; extend them to reading/library boundaries touched by M4.

## Spec Inputs

- Decide combined-projection transaction scope, content-presence schema and provider-scoped safe-eviction evidence.
- Define explicit redownload eligibility without weakening observed-absence protection.
- Specify annotation review, confirmation-bound tombstones, restoration and retained-byte behavior.
- Define remote-resume validation, current-device progress capture and cross-process stale-reader guarantees.
- Carry forward typed errors, exact-head/revision guards, transactional observation updates and rollback acceptance tests.
- Perform network transfer and EPUB preflight outside write transactions, then recheck revision, identity, state and content presence at commit.
- Keep BLOBs out of catalog reads; SQLite remains authoritative across separate connections.
- Test baseline: 15 sync-store, 3 reading-store and 3 library-store tests cover backfill, stale revisions, sequence acknowledgement, echo suppression, rollback after injected failure, selected-insertion guards, typed errors and lock contention. M4 must add upgrade/interrupt, competing connections, pause-and-change during download, evict/redownload, annotation review, lease teardown, single-head removal and remote progress selection.
