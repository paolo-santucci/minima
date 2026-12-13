# Native provider and storage review

Baseline: `c74b098`, M3 FR-10/11/12/25. Static review; no live calls.

## Findings

1. **Disconnect can be undone by stale setup or compensation.** The WebDAV setup may pause during verification with an unverified, inactive row. Disconnect can write those same values and advance only the process generation. On return, exact-row CAS can still match and activate the disconnected configuration. A failed reauthorization can likewise restore an obsolete active state. A durable attempt revision or another native ownership mechanism must distinguish these transitions and prevent stale credential writes or deletes. `sync_secret.rs` documents that a timed-out blocking backend mutation may still complete; a row CAS cannot undo a late write to a shared keyring account. Test disconnect during probe or failed reauthorization, and verify a late keyring write/delete cannot affect a replacement grant. See `src-tauri/src/sync_provider.rs` and `sync_provider_schema.sql`.
2. **Old Dropbox refreshes can contaminate the replacement grant's cache.** `sync_auth.rs` can store a late refresh after the lifecycle clears and seeds the cache; a stale failure can also clear the replacement. `sync_http.rs` detects stale generation for the original request but cannot undo the cache mutation. Scope cache writes and clears to the native grant and test both late success and late failure.
3. **Restart and cancellation need separate contracts.** Setup alone returns a provider handle. The settings snapshot must not be used to guess the generation. Native acquisition must be credential-free and not start traffic. `cancel_sync_connect` only covers authorization; a foreground run needs a distinct cancellation path that does not treat an already-dispatched write as rolled back.
4. **Capture and convergence are different durable facts.** SQL acknowledges exact sequence and journal revision together. Outbox emptiness may mean capture completed without publication. A success record must be destination-scoped, protected against stale completions and updated after completed reconciliation, including no-upload convergence.
5. **Status must sanitize storage as well as network failures.** The journal store currently passes string errors via IPC. Keep the public UI boundary typed, bounded and free of private diagnostic text.

## Spec Inputs

- Keep native composition in `lib.rs`, short lexical locking, parameterized SQLite CAS, existing transport allowlists and approval/scopes/credentials natively owned. Put foreground lifecycle or status in its own cohesive module.
- Production prerequisites include secure storage, explicit destination consent, verified active configuration and mandatory immutable preparation. Android credential storage and mobile Dropbox setup remain incomplete. No new arbitrary HTTP, paths, SQL or credential-bearing transport commands.
- Preserve bounds: 8 MiB journal transport, 12 MiB stored document, 50 MiB EPUBs; interruption, capacity errors and contention retain local changes.
- Baseline coverage: provider lifecycle and CAS, stale request rejection, fake authorization and conditional probes, outbox atomicity, and failed keyring deletion. Add deterministic lifecycle/cache races, run cancellation and teardown, restart/separate outcomes, destination switch and redaction.
