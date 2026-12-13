# Synchronization (v0.4 in development)

## Protocol v1

The local-first protocol uses an append-only operation journal. Each operation has a globally unique UUID, a SHA-256 publication identity, an entity key and explicit parent operation IDs observed when editing. Entity kinds are book metadata, highlight (including personal note), and per-device progress. Null payloads are tombstones, not physical file deletion. A merge is a deterministic union by operation ID; divergent payloads sharing an ID, missing parents, unrelated parents and cycles are rejected. A later edit supersedes only the versions it observed. Concurrent edits and edit/delete conflicts remain separate heads until explicit resolution. No last-writer-wins by device clocks, and no maximum-CFI progress heuristic.

The sync engine fetches a remote journal, atomically merges it into the local repository, and conditionally publishes the merged state using an opaque provider revision (create-only when absent). Revision conflicts retry with a fresh read, at most four times. Offline failures preserve the local journal and any already-ingested operations. No unconditional remote overwrite. Journal size is bounded to 8 MiB and 20,000 operations; compaction and history retention need a separate protocol design before larger libraries.

This increment implements domain logic, an in-memory reference repository and Dropbox/WebDAV journal adapters over an injected HTTP transport. Native SQLite now stages actual library imports and reading-state changes in a transactional outbox and provides a persistent journal repository. No production network or UI is enabled. Immutable EPUB transfer domain and provider request contracts are implemented; native binary transport is implemented; production orchestration and materialization are still absent. Production sync must upload and validate immutable EPUB bytes before publishing book metadata, preserve protected-content restrictions and never transfer SQLite databases, authentication secrets or device preferences.

Tests cover convergence, concurrent changes, tombstones, identity collisions, invalid graphs, per-device progress, conditional-write retries and interruption. CI results must be checked before declaring this increment validated.

## Provider adapters

WebDAV uses an existing HTTPS folder, GET and PUT with strong ETag / If-Match or If-None-Match: *. A 412 triggers a retry; other errors propagate. Servers must pass the conditional-write probe before production use. Dropbox uses its content API, ASCII-safe API-Arg headers, revision-based update and strict add without autorename. Only path/not_found and path/conflict are interpreted as missing and CAS conflict respectively. Native Rust transport uses HTTPS only, no redirects, bounded request/response sizes, timeouts, and checks journal endpoint, method, headers and conditional writes. Authentication headers are marked sensitive; network errors are sanitized. The transport is a native-resolved, provider-scoped command: native code resolves the approved provider kind, destination and credential, the WebView carries no credential or authorization header, and a caller-named kind or destination is accepted only when it exactly matches the approved native value. A caller-supplied `Authorization` header is rejected before any URL, method or header check. The native session owns Dropbox OAuth PKCE and platform credential storage, and the WebView never receives a token; provider contract tests use simulated responses and no live request has been made.

## Native provider session and trust boundary

Native code owns the provider session. The additive `sync_provider` table in `minima.sqlite3` records the provider kind, the approved destination, the approval time, the verification state (`unverified`, `verified`, `failed`), the active flag and the non-secret Dropbox app key; it has no secret column. The partial unique index `sync_provider_one_active` allows exactly one active provider, and the table CHECK requires an active row to be verified. Every write is a compare-and-swap transition in one IMMEDIATE transaction issued by a native lifecycle command (`connect_sync_provider`, `reauthorize_sync_provider`, `disconnect_sync_provider`); a lost compare-and-swap or a second activation writes nothing and reports `contention`.

Credentials live only behind one port, `sync_secret::SecretStore`: Secret Service on Linux, the system Keychain on macOS and iOS behind `cfg`, and a fail-closed `Unavailable` backend on every other target, including Android. No path falls back to plaintext, SQLite, the environment or the WebView. Each entry is a versioned envelope, and `store`, `load` and `delete` block on a bounded call that runs on a blocking pool, never on the UI thread and never under a provider-store guard. `read_sync_settings` reports credential availability and presence from envelope metadata only, so opening the settings panel never decodes a credential.

Dropbox setup uses the authorization code flow with PKCE S256 in the external browser. The desktop shell binds `127.0.0.1:53682` before it launches the browser, accepts one callback on `/callback` with a single-use state and an 8 KiB request-line bound, waits at most 300 s and exchanges the code exactly once. The `minima://oauth` adapter is behind mobile `cfg` and is authored-not-compiled here. The refresh token is written to the `SecretStore` only after the probe succeeds; the short-lived access token is kept in native process memory only, reused while it is live, refreshed once per call when absent or expired, and cleared on a Dropbox reauthorize and on disconnect so a new grant never reuses an old token. No token, verifier or code is serialized, logged or returned.

WebDAV setup takes an existing HTTPS folder and a transient Basic or Bearer credential. It rejects `http`, userinfo, query, fragment, whitespace, backslash and dot segments; it proves the folder with an authenticated `PROPFIND` at `Depth: 0` that must answer 207, then writes the credential to the `SecretStore` and runs the probe. A rejected folder leaves no row and no credential behind.

The verification gate decides whether a provider may become active. It creates one isolated `minima-probe-<32 lowercase hex>` object with create-only semantics, reads it back, requires a strong `ETag` (WebDAV) or a strong Dropbox revision, performs a conditional update with that validator and proves the superseded validator is rejected with 412/409 (Dropbox: 409 with `path/conflict`). The object is deleted with at most two attempts on every exit path. Success records `verified/active` and advances the session generation; a failed connect records `failed/inactive` and returns the probe error, while a failed reauthorize restores the previous row and credential. Every provider-scoped request checks the state gate before any credential load or network call, so an unapproved, unverified, failed or inactive provider is refused there.

The request gate order is normative: a caller-supplied `Authorization` header is rejected first, then the session generation, the provider row state, the destination policy and exact match, the request policy, the credential load, the generation again, the Dropbox access-token resolution and the generation a third time, then exactly one native `Authorization` header. The WebView passes the kind, the session generation and a destination hint; native compares the hint with the stored canonical value and never reads a scope or a credential from the caller. The session counter is shared by the lifecycle and the request gate and stays inside the JavaScript-safe integer range, so an activation or a disconnect invalidates every older request.

Errors use the closed 25-code `SyncErrorCode` union (`SYNC_ERROR_CODES` in `src/lib/sync/provider-session.ts`) and serialize as `{code, message}`. The message is a native constant per code: no provider body, path, keyring identifier, token or password is interpolated. The WebView maps each code to one sanitized sentence in `src/lib/sync/settings.ts` and replaces an unknown code or rejection shape with a generic message, so provider text never reaches the panel. No live request, login or folder check has been executed; the gate is exercised only with injected, scripted and loopback-fixture senders.

## Local durable staging

SQLite triggers capture book metadata and reading-state snapshots in the same transaction as the existing native writes. Existing data is seeded once. The outbox coalesces repeated changes per book/entity snapshot until consumed; it does not preserve every intermediate keystroke or page turn. Each row has an increasing sequence. A journal snapshot uses optimistic revision checking; acknowledging an outbox sequence and storing the journal plus observed-version mapping is one transaction. A newer outbox row is never consumed by an older acknowledgement. The capture service converts snapshots into causal operations, suppresses duplicates, creates highlight tombstones and keeps a stable device ID. It supersedes only locally observed versions, not remote-only heads. A bounded capture call is available for future native sync orchestration; it is not automatically invoked yet. Oversized or invalid data remains in the outbox and normal local reading continues. Browser preview does not stage sync operations. Materializing remote changes into the reader and resolving conflicts are not implemented. Future remote materialization must update observed versions transactionally without generating echo operations.

The transport command is registered for future orchestration, but no production UI invokes it. The transport is a native-resolved, provider-scoped command rather than a caller-authorized one: native code resolves the approved provider kind, destination and credential from native-owned configuration and platform secure storage, and the caller's named kind, session and destination must match those native values exactly. The trust boundary is native-owned, and a caller-supplied `Authorization` header is rejected before request validation. The former caller-scoped `sync_http_request` and `sync_binary_request` commands are removed in this wave and replaced by `sync_provider_request` and `sync_provider_binary`; scripted-sender and loopback-fixture tests cover the HTTP rules and the WebDAV and Dropbox conditional-write semantics, while a live-provider confirmation remains owner-gated. No live credentials or requests were used. Binary EPUB transfers use a separate provider-scoped command with the same HTTPS-only, no-redirect client.

## Immutable EPUB objects

Each publication is stored under the same configured remote folder as the journal, using the flat, content-addressed filename `minima-book-v1-<sha256>.epub` (no remote folder provisioning required). The transfer service verifies the SHA-256 identity and the existing conservative EPUB ZIP/DRM preflight before sending or returning a downloaded record. Maximum publication size is 50 MiB, consistent with local import. Protected/obfuscated books are refused. This is a structural preflight, not full EPUB conformance or a security audit.

The service prepares newly live book identities before a conditional journal publication. Dropbox uses strict add without autorename; WebDAV uses If-None-Match: * and expects HTTP 201 for creation. If creation conflicts, the existing bytes are downloaded and validated; corrupt objects are not overwritten. If upload or validation fails, the journal is not published. Previously referenced remote books are assumed present until downloaded; each download verifies the content. Tombstones never physically delete immutable objects. Garbage collection and repair of externally deleted objects remain open. No automatic retry of a partial body, chunked upload or streaming yet.

Binary provider request contracts use an injected transport. The SyncEngine has a publication-preparation hook; production orchestration must supply it. The download returns a verified record but deliberately does not save it through the ordinary local import path (which would echo remote mutations). The native binary transport restricts requests to content-addressed EPUB names within the approved native folder, forbids replacement and bounds successful downloads to 50 MiB and other replies to 64 KiB. IPC uses bounded Base64, while the provider receives raw bytes; this is not streaming IPC. Durable remote materialization and real-provider tests remain required. Native validation and IPC codec tests are included; CI and on-device validation are pending. No cloud traffic has been enabled.

## Bounded sync cycle

A native composition factory now pairs the SQLite capture repository and library source with the same provider folder for journal and binary transports. The coordinator requires publication preparation, drains up to 128 staged snapshots per invocation, and returns a deferred result without network access if capture reports remaining work. A later invocation resumes durable staging. Overlapping calls on one coordinator are rejected; the guard is released after failures. Callers must reuse a single active coordinator. This is a composition boundary, not a consent boundary or scheduler. No UI invokes it, and remote changes still only enter the journal, not reader state. Provider kind, approved destination and credential are resolved by the native trust boundary, not supplied by the caller. CI for the new regression tests is pending; prior native binary transport CI passed.

## Remote highlight materialization (initial domain increment)

A read-only persistent repository plan defers while the outbox contains pending snapshots. For a live, unconflicted book, the pure projection compares each local highlight against its observed operation before applying an unambiguous journal head; concurrent versions and local divergence are deferred, including edit/delete conflicts. Local progress and pace are never changed. It returns a projected state and observed-version updates, without marking anything observed or writing SQLite. A future native transaction must compare the original reader state, journal revision and absence of pending edits, persist both changes atomically and suppress echo triggers. Book materialization, selective downloads, conflict resolution UI and device/provider validation remain open. Regression tests added; CI pending.


### Native atomic application (existing local reader rows)

The native bridge now provides a guarded transaction for a projected state. It refuses stale journal revisions, pending outbox work, absent local book/state rows and mismatched reader state. It preserves local progress and pace, writes the updated observed mapping with the reader state, and removes only the trigger-generated state echo before committing. The repository returns null on contention; callers must reload before retrying. No production caller exists: in-memory reader edits and initialization of absent rows must be coordinated first. Rust regression coverage added; new CI pending.


### Missing local reader rows

For an existing local book, the native transaction accepts an explicit null expected state to create a reader row only if still absent, with null CFI and default 225 words/minute. The same journal revision, outbox, observed-version and echo-suppression guards apply. The separate repository method must only be invoked after checking legacy migration and excluding active reader sessions; no production caller is wired. Regression coverage is pending CI.


### Migration-aware inactive reader boundary

The persisted-state service now distinguishes a missing row from a default reading state, performing conditional legacy migration first. The inactive highlight materializer holds a per-book in-process lease throughout lookup and atomic application, defers on active readers or native contention, and releases on errors. The App must share this lease with reader sessions and keep it through queued saves before production wiring. Native revision/outbox/state guards remain required across processes. New regression tests pending CI; no production cloud traffic enabled.


### Reader session integration

The App now acquires the shared per-book gate before state lookup or legacy migration, refuses a busy book, and releases only after the accepted save queue settles. Closing invalidates stale callbacks before draining; opening failure and unmount also clean up the lease, including an in-flight state lookup. The native inactive highlight materializer factory shares the same gate and persisted-state service. No scheduler or cloud network is activated. Native CAS is still required across processes. Added lifecycle/queue regression tests; CI pending.


### Remote book metadata projection

A read-only per-publication plan distinguishes new downloads, causal metadata updates, unchanged records and explicit deferrals. Concurrent heads, tombstones, unobserved or divergent local metadata, and previously observed but absent catalog rows are preserved; absence may mean deliberate eviction. Planning defers while the outbox is pending and carries the journal revision and candidate observed operation, but does not acknowledge it, fetch EPUB bytes or alter the catalog. A future native transaction must check the original catalog row, journal revision and empty outbox, verify downloaded bytes with the existing preflight, and atomically suppress import echoes. Selective download and deletion policies remain separate. No production network is enabled. Regression tests added; CI pending.


### Existing catalog metadata application

The persistent repository can now apply a causal metadata update to an already downloaded publication through a typed native transaction. It compares revision, empty outbox, expected catalog metadata and observed book history, rejects competing heads and updates only the metadata columns and observed version atomically. The immutable BLOB is neither read nor changed. A metadata-update trigger stages ordinary edits; the transaction removes only its own echo. Contention returns null and requires a fresh catalog read. This path does not insert missing books or activate production network access. Regression tests are included, pending CI.


### Selected remote publication insertion

An explicit selected-book repository operation reads the original journal revision, defers pending local snapshots, and downloads only an unobserved live unconflicted publication. It verifies the existing EPUB ZIP/DRM preflight and SHA-256 before bounded binary IPC. Native storage rechecks size and digest and uses the same atomic catalog transaction as metadata updates: the catalog row must remain absent, the journal and unrelated observations unchanged, the candidate the sole live head, and the previous observation absent. The insertion and observation commit together; the import trigger echo is removed inside the transaction. No existing BLOB is replaced. CI for new regressions is pending. Callers must still coordinate legacy migration and explicit selection; the transport resolves the provider session natively; no production caller, network or background sync is enabled.

The selected-download composition now checks canonical native catalog metadata and migrates only the selected legacy book before allowing an absence-based download. It reloads canonical metadata after migration, propagates failures, and holds the shared per-book reader lease until the guarded download settles. Existing local publications never request bytes from the provider through this path; the native insertion guard still handles concurrent imports. A native factory supplies the provider-scoped Dropbox/WebDAV binary adapter without starting network activity. This is not a production consent boundary or UI. Explicit selection UI, eviction/redownload policy and conflict UX remain open. Regression tests are pending CI.

### Read-only remote catalog

The persistent journal repository exposes one revision of the last merged catalog, without fetching provider data or EPUB bytes. Each publication retains every current causal head (including tombstones) and the last locally observed operation ID; entries are sorted by fingerprint. A pending local snapshot defers the listing. Neither a live head nor an observation establishes local byte availability or permission to download: selection must still use the migration-aware guarded download path. No catalog writes, conflict resolution, production network or UI are enabled. Regression tests are pending CI.


### Advisory local availability

Native catalog presentation joins the last merged journal revision with canonical native metadata and legacy IndexedDB keys, without reading EPUB bytes, migrating records or contacting a provider. Native rows take precedence; a legacy key is a possible local copy, not verified availability. Only a sole live, unobserved entry absent from both catalogs is eligible for an explicit download request. Conflicts, tombstones and previously observed absences remain visible and cannot authorize download. Pending outbox capture defers listing; storage errors propagate. Separate local and journal reads are advisory rather than an atomic snapshot, so the selected-download path must recheck all guards. No production UI or traffic is enabled. Regression tests are pending CI.


### Revision-bound selection

A selectable live catalog row can produce an explicit request containing the publication identity, displayed journal revision and causal head. The migration-aware materializer forwards the request to the persistent repository, which defers stale or mismatched selections before fetching bytes. A concurrent change during transfer is still rejected by native CAS. Existing direct guarded calls remain supported; future catalog UI callers must supply the selection. Conflicts and tombstones remain visible but not selectable. No provider or UI is enabled by this contract.

### Native read-only catalog panel

The library exposes an explicitly opened native-only panel for the last merged local catalog. It distinguishes local availability from causal status, displays every competing version and deletion record, and clears stale rows on refresh, including pending and failed reads. No network request, EPUB transfer or conflict resolution is initiated; downloads remain disabled until a provider is verified and active in the native session. Browser preview remains unchanged. Regression tests cover the pure presentation mapping; native runtime validation remains open.


### Explicit book conflict resolution planning

An explicit choice is bound to the displayed journal revision, publication identity, complete reviewed causal head set and selected head. The read-only repository rejects pending local capture and stale revisions; the pure planner rejects incomplete, duplicated, superseded or excessive head sets. A valid plan proposes a single causal book change with all reviewed heads as parents, preserving the selected metadata or tombstone. No journal operation is appended, observation changed, or local file deleted by planning. Atomic native persistence, local catalog coordination and confirmation UI remain required; provider authorization is owned by the native session described above. Regression coverage is pending CI.


### Atomic live conflict resolution for existing books

A revision-bound explicit review of all current book heads may resolve to a chosen live version for an existing, previously observed local catalog row. The native validator checks that exactly one new operation names every current head and retains the selected payload; unrelated operations and observations must be unchanged. The shared SQLite transaction checks revision, empty outbox and the expected catalog metadata, updates metadata and observation together, and suppresses its own trigger echo. Immutable bytes are untouched. Tombstone and remote-only choices defer; the repository is not wired to UI or provider activation. Regression tests are pending CI.


### Local conflict coordination

A catalog review can select a live version only for a conflicting, previously observed native publication. Its request retains the displayed revision and every displayed head. The local resolver acquires the shared per-book reader lease, reads canonical metadata without legacy migration or EPUB bytes and forwards the reviewed selection to the guarded native transaction. Active readers, missing native rows and stale or rejected reviews defer without authorizing any alternate mutation. The lease is released on success, deferral or failure; storage errors propagate. Explicit confirmation and library refresh must be supplied by the UI before use. No provider request, deletion, or download is initiated. Regression tests are pending CI.

### Explicit local conflict confirmation

The native catalog offers a two-step review and confirmation only for an eligible live version of a previously observed local book. The displayed revision and complete head set travel unchanged to the guarded resolver. On success the library uses committed metadata and the panel reloads the merged snapshot. Rejected or failed requests clear the confirmation and refresh the view; there is no automatic retry. Deletion and remote-only entries remain informational. No production provider access or byte mutation is enabled. Browser tests simulate native IPC; real-device validation remains open.


### Remote-only live conflict resolution

The persistent repository and native IPC now support a separate journal-only transaction for an explicitly reviewed live version of a remote-only, previously unobserved book. The native transaction requires an unchanged revision, an empty outbox, absent catalog row and absent prior book observation; it validates the exact single causal append and preserves the entire observed mapping. Resolving a remote conflict does not make the book downloaded or authorize physical deletion. A subsequent selective download requires its own explicit selection and existing guarded transfer. Callers must exclude legacy copies and active readers before use; no UI or provider activation. Regression tests pending CI.

### Remote-only conflict coordination

A separate native composition accepts an explicitly reviewed remote-only live conflict selection. It acquires the shared per-book reader lease, checks current canonical catalog metadata and legacy IndexedDB keys without migrating or loading EPUBs, and forwards the unchanged review only when both catalogs lack the selected identity. A possible local copy, active reader or rejected atomic review defers; storage errors propagate and the lease is released on every outcome. The legacy check is advisory across storage systems; native CAS still enforces catalog absence, revision and outbox across processes. This commits no local observation or bytes and does not activate the UI, provider or deletion. Regression tests pending CI.

### Explicit remote-only conflict confirmation

The native catalog now offers the same two-step review for a live version of an unobserved remote-only conflict. The reviewed scope, revision and complete head set are retained through confirmation: a remote review cannot fall back to local mutation if availability changes. A successful remote resolution refreshes only the catalog, leaving the book undownloaded. Rejection or failure clears the review; no automatic retry, deletion, download or provider access occurs. Observed absent entries, possible legacy copies and deletion choices remain ineligible. Unit and simulated native IPC browser regression coverage added; runtime validation remains open.


### Remote-only tombstone resolution boundary

The remote-only journal transaction accepts explicit live or deletion intent. A deletion review can append only the exact selected tombstone with all current competing heads as parents, preserving observations and checking catalog absence, revision and outbox atomically. The live path still rejects tombstones and the local conflict transaction remains live-only. No EPUB bytes, annotations, reading state or provider objects are deleted; cache eviction is a separate policy. The existing UI and reader/legacy coordinator remain live-only until a separate deletion confirmation is wired. Regression tests pending CI.
