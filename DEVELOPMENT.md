# Minima development memory

## Product and decisions

- Linux, Android, iOS; text and remaining chapter time only while reading.
- Local-first; EPUB without DRM for MVP; Dropbox and WebDAV; one Markdown file per book for Obsidian.
- Readium LCP and Adobe DRM after MVP, subject to contracts and technical feasibility.
- MPL-2.0; Tauri 2, Svelte 5, TypeScript, Rust, foliate-js (pinned), SQLite target.
- TDD, Clean Code, SOLID, SLAP. Keep pure domain logic independent of UI and persistence; add tests for changes. Never mark unexecuted tests as passed.

## Status (2026-12-08)

PoC baseline `c835026` passed [CI](https://github.com/paolo-santucci/minima/actions/runs/48100994685) (audit, frontend checks/build, Chromium + WebKit E2E, Linux native job). No mobile device or live provider validation. Publication isolation is defense in depth, not a security audit. Use trusted books.

Reading Core: adaptive reading pace per book, with bounded samples from deliberate page turns in the same spine section; no background, long pauses, jumps or reverse samples. The estimate persists with reading state. Time now uses primary TOC boundaries, including fragment anchors and multiple spine sections, with section fallback. Swipe-based learning is not yet implemented. Tests added; current CI must be checked.

Native reading state now uses Rust/SQLite through typed commands; lazy migration from IndexedDB is conditional and non-destructive. Native library metadata and immutable EPUB bytes now use SQLite too, with conditional import of missing legacy books and SHA-256 verification. Browser preview retains IndexedDB. Catalog queries exclude book BLOBs; native import uses bounded Base64 and binary reads, pending on-device validation. Rust and TypeScript tests added; check current CI and exercise native IPC on a real device.

Typography is configurable through temporary controls (serif/sans, size, spacing, margins) with device-local persistence. Added chapter-boundary and typography domain tests. CI 48120033901: native Rust job and both Obsidian reader flows passed; both typography E2E tests timed out on the Font label. Added explicit accessible name and corrected panel heading; frontend CI 48156870933 passed, including all four E2E tests. Native job for 9db0115 had already passed.

Obsidian v0.3 started: deterministic fingerprinted filenames, checksum-protected managed section, idempotent replacement, preserved manual content outside the region, conflict refusal for edited/legacy/wrong-book notes. Browser exports an updated copy; desktop selects a file through native dialog and uses guarded atomic replacement (external concurrent write race remains). No direct mobile vault integration; desktop control is capability-gated. Invalid UTF-8 updates are refused and portable filenames are bounded by UTF-8 bytes. Tests added; see [Obsidian](docs/obsidian.md).

Sync v0.4 started: versioned causal operation journal, explicit observed parents, multi-value conflicts (including edit/delete), per-device reading progress, deterministic merge, bounded CAS retries. In-memory repository is only a reference implementation; not yet connected to library, SQLite or network. Dropbox and WebDAV journal adapters added over an injected HTTP transport (strong ETag/revision CAS, strict creation, simulated HTTP tests). Native transport, credentials, actual book transfer, production mutation journal and materialization still open. No production sync enabled. Sync domain checks and unit tests passed on 5817438; full baseline CI 48157517906 passed (852d227).

Native SQLite sync outbox now captures actual book/state writes transactionally, seeds legacy records once, and coalesces pending snapshots. Persistent journal repository uses revision CAS and atomic acknowledgement, retains a local observed-version map and device ID, and generates highlight tombstones. Native HTTPS journal transport now implemented (endpoint/header validation, conditional writes, no redirects, byte/time bounds); not wired to production sync UI. Remote materialization, automatic capture orchestration, provider configuration and secure auth remain open. Full CI 48169807877 passed on 61b1ba9, including native Rust/outbox/transport and frontend E2E.

Immutable EPUB object transfer added: content-addressed flat filenames, 50 MiB bound, SHA-256 and DRM/ZIP preflight on send/download, create-only Dropbox/WebDAV binary adapter contracts, verification after creation conflict, journal prepublication hook. Binary native transport, authorized scope, credential storage, remote materialization and live tests remain open. No cloud traffic enabled; new tests pending CI.

Development container: `ghcr.io/paolo-santucci/minima` (container/, CONTAINER.md, container.yml) provides Node.js 22, stable Rust, the Tauri 2 Linux prerequisites, Playwright system libraries and the developer CLI tools for rootless Podman, airtight-box or Docker; `minima-bootstrap` installs dependencies, Foliate and the Playwright browsers per checkout, `minima-smoke-test` checks image, project (check, unit tests, build, cargo lib tests) and full (Playwright) levels. Checked at authoring only with `bash -n` and runs outside the image; the image build and smoke tests run in the new workflow.

## Work remaining

Native IPC and migration validation; semantic chapter/typography verification on real books; Obsidian native dialog/IPC and merge validation; mobile export; cloud sync and credentials; mobile validation; lockfiles and reproducible builds. See [architecture](docs/architecture.md), [PoC](docs/poc.md), [roadmap](docs/roadmap.md) and [development setup](docs/development.md).
