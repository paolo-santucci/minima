# Synchronization (v0.4 in development)

## Protocol v1

The local-first protocol uses an append-only operation journal. Each operation has a globally unique UUID, a SHA-256 publication identity, an entity key and explicit parent operation IDs observed when editing. Entity kinds are book metadata, highlight (including personal note), and per-device progress. Null payloads are tombstones, not physical file deletion. A merge is a deterministic union by operation ID; divergent payloads sharing an ID, missing parents, unrelated parents and cycles are rejected. A later edit supersedes only the versions it observed. Concurrent edits and edit/delete conflicts remain separate heads until explicit resolution. No last-writer-wins by device clocks, and no maximum-CFI progress heuristic.

The sync engine fetches a remote journal, atomically merges it into the local repository, and conditionally publishes the merged state using an opaque provider revision (create-only when absent). Revision conflicts retry with a fresh read, at most four times. Offline failures preserve the local journal and any already-ingested operations. No unconditional remote overwrite. Journal size is bounded to 8 MiB and 20,000 operations; compaction and history retention need a separate protocol design before larger libraries.

This increment implements domain logic, an in-memory reference repository and Dropbox/WebDAV journal adapters over an injected HTTP transport. It is not connected to production mutations, SQLite, a concrete native HTTP transport, or UI. EPUB transfer is not implemented. Future sync must upload and validate immutable EPUB bytes before publishing book metadata, preserve protected-content restrictions and never transfer SQLite databases, authentication secrets or device preferences.

Tests cover convergence, concurrent changes, tombstones, identity collisions, invalid graphs, per-device progress, conditional-write retries and interruption. CI results must be checked before declaring this increment validated.

## Provider adapters

WebDAV uses an existing HTTPS folder, GET and PUT with strong ETag / If-Match or If-None-Match: *. A 412 triggers a retry; other errors propagate. Servers must pass the conditional-write probe before production use. Dropbox uses its content API, ASCII-safe API-Arg headers, revision-based update and strict add without autorename. Only path/not_found and path/conflict are interpreted as missing and CAS conflict respectively. No access tokens are stored by this increment. Native transport must reject redirects, limit response bytes and timeouts, validate endpoint scope, and keep credentials out of logs. OAuth PKCE and secure credential storage remain open. Provider contract tests use simulated responses; no live requests have been made.
