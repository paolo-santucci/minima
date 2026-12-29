**LIB-007 (proposed; sorting superseded by LIB-010).** Provide a lightweight library search. It is a library-level convenience, not a permanent reader control, and must not block core mobile release work unless accepted into MVP. Covers, grouping, sorting and series folders were approved on 2026-12-18 (§5.4).

# Minima — Product and Technical Specification

> Nothing but the book.

| Document field | Value |
| --- | --- |
| Document ID | MIN-SPEC-001 |
| Revision | 1.0 draft for review |
| Baseline date | 2026-12-12 |
| Product | Minima |
| Primary platforms | iOS and Android |
| Secondary platform | Linux desktop |
| Reference repository | [paolo-santucci/minima](https://github.com/paolo-santucci/minima) |
| Inspected baseline | [`e54b2f2dd7c4ee6d98395dc0f534d61d7f9f2a7e`](https://github.com/paolo-santucci/minima/tree/e54b2f2dd7c4ee6d98395dc0f534d61d7f9f2a7e) (`main`) |
| Application version in manifests | 0.1.0 |
| Development milestone | v0.4 synchronization in progress |
| Last amendment | 2026-12-21: the sync folder is minima's own storage; remote library discovery is withdrawn, covers travel with the library (owner decision D18; delta `docs/specs/sp-20261221-app-owned-storage-spec.md`). 2026-12-18: remote library, canvas and quote export, Settings (`docs/specs/sp-20261218-library-export-settings-spec.md`) |
| License | Mozilla Public License 2.0 (MPL-2.0) |
| Audience | Product owner, developers, QA engineers, maintainers and contributors |

## Table of contents

1. [Purpose and interpretation](#1-purpose-and-interpretation)
2. [Product vision and scope](#2-product-vision-and-scope)
3. [Platform priorities and release strategy](#3-platform-priorities-and-release-strategy)
4. [User experience and interaction design](#4-user-experience-and-interaction-design)
5. [Library and publication management](#5-library-and-publication-management)
6. [Reading engine and navigation](#6-reading-engine-and-navigation)
7. [Reading time and adaptive pace](#7-reading-time-and-adaptive-pace)
8. [Highlights and personal notes](#8-highlights-and-personal-notes)
9. [Obsidian and Markdown export](#9-obsidian-and-markdown-export)
10. [Synchronization architecture and requirements](#10-synchronization-architecture-and-requirements)
11. [Provider-specific integration](#11-provider-specific-integration)
12. [Data model and persistence](#12-data-model-and-persistence)
13. [Application architecture and interfaces](#13-application-architecture-and-interfaces)
14. [Mobile platform integration](#14-mobile-platform-integration)
15. [Security, privacy and publication rights](#15-security-privacy-and-publication-rights)
16. [Non-functional requirements](#16-non-functional-requirements)
17. [Error handling and recovery](#17-error-handling-and-recovery)
18. [Testing, quality and development environment](#18-testing-quality-and-development-environment)
19. [Release gates and delivery roadmap](#19-release-gates-and-delivery-roadmap)
20. [Traceability and implementation status](#20-traceability-and-implementation-status)
21. [Open decisions and known risks](#21-open-decisions-and-known-risks)
22. [Glossary and references](#22-glossary-and-references)

## 1. Purpose and interpretation

### 1.1 Purpose

This specification defines the intended behavior, interfaces, architecture, constraints, verification criteria and release conditions for Minima. It is both a product requirements specification and a software design baseline. It is not a claim that every specified capability is already available. It reconciles the original product vision with the implementation observed at the pinned repository revision and makes remaining work explicit.

The repository is the source of truth for implemented behavior. This document is the proposed consolidated source of truth for future requirements, subject to owner approval. If existing code differs from a target requirement, the discrepancy is a documented gap, not permission to silently redefine the requirement. The technical memory (`DEVELOPMENT.md`) should record changes in decisions and validation evidence over time.

### 1.2 Normative language

- **SHALL** identifies a mandatory target requirement; **SHALL NOT** identifies a prohibition.
- **SHOULD** identifies a desirable default; deviations require a documented reason.
- **MAY** identifies an optional capability or implementation choice.
- **MVP** means the first usable release meeting the mobile-first acceptance gates in section 19, not the current manifest version or a green CI run.
- A **proposed** requirement is a candidate design decision, not an already approved product commitment. Proposed numerical service targets require measurement and owner approval.

### 1.3 Evidence and maturity labels

| Label | Meaning |
| --- | --- |
| A — Automatically validated | Relevant code exists and automated tests or the inspected CI provide evidence. Does not imply native-device validation. |
| I — Implemented | Code exists, but the complete runtime behavior or acceptance criterion has not been demonstrated. |
| P — Partial | A domain component, adapter, or preliminary flow exists; an end-to-end capability is missing. |
| N — Not implemented | Required or proposed target behavior is absent from the inspected baseline. |
| D — Deferred | Outside the MVP or awaiting a product decision, license, or technical feasibility result. |

Status labels apply to the particular behavior being described, not to an entire feature family. For example, passing a WebKit browser test does not validate an iOS application, and passing a mocked Dropbox adapter test does not validate a Dropbox account connection.

### 1.4 Verified baseline

The inspected `main` revision has two successful workflows:

| Evidence | Result | Scope |
| --- | --- | --- |
| [Application CI 48735499387](https://github.com/paolo-santucci/minima/actions/runs/48735499387) | Success | npm audit, Svelte/TypeScript checks, frontend unit tests, production frontend build, Chromium/WebKit browser E2E, Linux Rust library tests. |
| [Container image 48735499434](https://github.com/paolo-santucci/minima/actions/runs/48735499434) | Success | Container script lint, image build, image smoke test, bootstrap and project smoke test, publication to GHCR. |

These are recorded workflow results, not tests independently rerun for this specification. The repository has no initialized Android or iOS application projects at this baseline. Native packaging is disabled in Tauri configuration. No live cloud credentials, provider validation, mobile-device results, or store distribution evidence were established. The existing sync code is substantial, but production synchronization is not enabled. The baseline uses trusted EPUBs pending a fuller security assessment.

## 2. Product vision and scope

### 2.1 Vision

Minima is a local-first ebook reader designed to make reading the dominant activity. When a book is open, the application should disappear visually: the publication occupies the available display, accompanied only by a subtle indicator of time remaining in the current chapter. Library management, typography, navigation, highlights, note export and synchronization are available when requested, not continuously imposed on the reading surface.

The product is intended primarily for phones and tablets running iOS or Android. Linux provides a complementary desktop reading experience and a convenient development and test environment. Platform-specific implementation choices shall not reverse this hierarchy.

### 2.2 User needs

| Persona | Need | Expected outcome |
| --- | --- | --- |
| Focused reader | Read without distracting menus or statistics | Start reading quickly and remain immersed. |
| Frequent reader | Understand whether a chapter fits available time | See a useful estimate personalized to the book and reading pace. |
| Knowledge worker or student | Retain passages and personal reflections | Collect durable highlights and export to a personal Obsidian vault. |
| Multi-device reader | Continue on a phone, tablet or Linux computer | Synchronize books and reading state without a Minima account. |
| Offline reader | Read in transit or without connectivity | Downloaded publications and local changes remain accessible. |
| Privacy-conscious reader | Keep a personal reading library under personal control | Use a chosen provider without mandatory analytics or a proprietary service. |

### 2.3 MVP scope

| Capability | Priority |
| --- | --- |
| DRM-free reflowable EPUB 2 and EPUB 3 import and reading | Mandatory |
| Minimal full-screen-style reading surface with chapter time | Mandatory |
| Library, durable local storage and resume | Mandatory |
| Touch navigation, selection, highlights, notes and accessible temporary controls | Mandatory |
| Per-device typography and adaptive reading pace | Mandatory |
| One Markdown note per book, with safe repeat export to an Obsidian-compatible location | Mandatory |
| Dropbox and WebDAV synchronization, including offline reconciliation and conflict preservation | Mandatory |
| Real iOS and Android applications with native file access and validated lifecycle behavior | Mandatory |
| Linux desktop support, keyboard navigation and native export | Secondary; required for a supported Linux release |
| Shared library: a book imported on one device appears on every synchronized device with its metadata and cover, and downloads when first opened (LIB-012, LIB-016; replaces remote library discovery, withdrawn 2026-12-21) | Mandatory |
| Library grouping (author, publication year, title letter) and sorting (publication date, author, title), chosen by the user | Mandatory |
| Series shown as folders when the library holds two or more books of the series | Mandatory |
| Download on first opening, with a visible "not on this device" signifier | Mandatory |
| Book map export as an Obsidian canvas (JSON Canvas 1.0) | Mandatory |
| Single-quote export as a Markdown note, share sheet on mobile | Mandatory |
| Settings view: synchronization, Obsidian note export, map export, quote export, with metadata placeholders in templates | Mandatory |
| Readium LCP | Post-MVP, feasibility and certification dependent |
| Adobe DRM | Post-MVP, SDK and licensing dependent |

The intended EPUB scope is reflowable text first. Fixed-layout EPUB, complex scripts, vertical writing, media overlays and embedded audio/video need explicit compatibility testing before support claims. Support for PDF, MOBI, AZW, CBZ, audiobooks, book purchasing, OPDS browsing, social reading and a server-hosted Minima account is not part of this MVP specification. No feature shall be added merely to match the feature count of another reader.

The owner approved covers in the grid, grouping, sorting and series folders on 2026-12-18 (§5.4). Library search remains proposed (LIB-007).

### 2.4 Product principles

**PRD-001 — Reading first.** The normal reading view SHALL contain the publication and the status line (time or pages left in the chapter) only, except for transient system UI or necessary accessibility and error feedback.

**PRD-002 — Offline first.** Local reading and annotation operations SHALL NOT require a network connection, login or successful synchronization.

**PRD-003 — Ownership.** User books, notes and reading state SHALL remain locally accessible. Sync SHALL be opt-in and use the user's chosen storage account. No mandatory Minima backend or account.

**PRD-004 — Preserve information.** A retry, import, export, conflict or migration SHALL NOT silently discard user-authored text or overwrite an unseen concurrent edit.

**PRD-005 — Shared implementation.** Platform behavior SHALL use shared application logic unless a system integration genuinely requires native code.

**PRD-006 — Mobile first.** Design and release decisions SHALL prioritize iOS and Android touch interactions, small displays, battery use, file access and OS lifecycle constraints over desktop convenience.

## 3. Platform priorities and release strategy

| Layer | iOS — primary | Android — primary | Linux — secondary |
| --- | --- | --- | --- |
| Application runtime | Tauri 2, Rust | Tauri 2, Rust | Tauri 2, Rust |
| WebView | WKWebView / WebKit | Android System WebView / Chromium | WebKitGTK |
| Shared UI | Svelte 5, TypeScript, HTML/CSS | Same | Same |
| Publication renderer | foliate-js | Same | Same |
| Native extensions | Swift as necessary | Kotlin as necessary | Rust / desktop integrations |
| Local database | Bundled SQLite through rusqlite | Same | Same |
| Secure credential facility (target) | Keychain | Keystore-backed secure storage | Secret Service or equivalent |
| Native document access (target) | System document picker and share sheet | Storage Access Framework and share intents | File chooser and regular files |
| Build toolchain | macOS, Xcode, Apple SDK, Rust targets | Android SDK/NDK, Gradle, JDK, Rust targets | Linux, Rust, GTK/WebKitGTK dependencies |
| Delivery (target) | Signed application, TestFlight/App Store | Signed APK for testing, AAB for Play distribution | Supported Linux package(s), format TBD |
| Baseline validation | Not initialized | Not initialized | Native library CI green; interactive runtime and packaging not verified |

**PLAT-001.** A primary-platform release SHALL require a successful native build, signed test installation and physical-device acceptance on both iOS and Android. A Linux build or browser E2E result SHALL NOT substitute for these gates.

**PLAT-002.** The shared frontend and Rust core SHALL be the default implementation path. Swift and Kotlin are reserved for OS APIs, permissions, credential access, intents, lifecycle or future licensed SDK bridges. SwiftUI and Jetpack Compose are not the current application UI frameworks.

**PLAT-003.** Linux SHALL retain equivalent core reading behavior; desktop-specific features are permitted where mobile OS constraints prevent an identical interaction. The Linux development container is not the mobile build toolchain.

**PLAT-004.** Minimum supported OS versions, device classes, target SDK/API levels, supported Linux distributions and architecture coverage SHALL be established before beta distribution. They are not assumed by this document. Fedora is the proposed developer reference environment; the development image uses Ubuntu 24.04.

**PLAT-005 (proposed).** Prioritize recent and minimum-supported phones, one small-screen device per OS, and tablets with portrait and landscape layouts. Linux testing should include Wayland and a supported X11 environment if both are claimed.

## 4. User experience and interaction design

### 4.1 Information architecture

The library is the entry point when no publication is open. The primary navigation path is library → book → reading. There is no permanent tab bar inside the reader. A book contains transient reader controls, contents, highlights, typography and export operations. Sync setup and status should live at library level, rather than compete with the reading surface: the library header's sync cloud (named Synchronize now) starts the explicit synchronization and opens nothing, the reader's top bar holds the same cloud among its transient controls (owner decision, 2026-12-24), provider setup lives in the Settings view (UX-017) opened by the header's Settings button, and one muted line under the header names the synchronization state and opens the full synchronization status (UI design bible §6.6).

```mermaid
stateDiagram-v2
    [*] --> Library
    Library --> Importing: Select publication
    Importing --> Library: Imported, cancelled or refused
    Library --> Reading: Open book
    Reading --> Controls: Central tap / status tap / keyboard
    Controls --> Reading: Dismiss or navigate
    Controls --> Contents
    Controls --> Highlights
    Controls --> Typography
    Contents --> Reading: Navigate to target
    Highlights --> Reading: Jump to passage
    Typography --> Controls: Close panel
    Reading --> Selecting: Select text
    Selecting --> Reading: Save or cancel highlight
    Controls --> Library: Close book
    Library --> Settings: Settings button
    Settings --> Library: Back
    Library --> SeriesFolder: Open series
    SeriesFolder --> Reading: Open book
```

This diagram describes target states. The current implementation keeps much of this state inside `src/App.svelte`; it is not a formal state-machine library.

### 4.2 Screen and state requirements

| ID | Screen or state | Required behavior | Baseline |
| --- | --- | --- | --- |
| UX-001 | Library, empty | Product identity and a clear import action; no account setup barrier. | A |
| UX-002 | Library, populated | A Continue reading card for the book last read on this device (device-local, descriptive only), then the grouped grid of covers with title and author (LIB-010), series folders (LIB-011) and availability signifiers (LIB-012); book actions (LIB-013) open on a long press, right-click, the keyboard menu key or a focus-only Actions button. A book without a stored cover image gets a typographic cover drawn from the appearance tokens. Open an entry without loading all EPUB BLOBs into UI state. | A (native catalog query), I (native IPC) |
| UX-003 | Opening and importing | Show concise progress or busy state; prevent conflicting open/import commands. | I |
| UX-004 | Reading | Publication plus a status line showing the time or the pages left in the chapter; a tap on the status line switches between the two and the choice persists on the device. No permanent toolbar. | A |
| UX-005 | Temporary controls | A top bar with Library, the book title and the chapter; a position row; and three items: Contents, Highlights and Appearance (typography and theme). Export is a book-level action and lives in the book map header and the library book actions (owner decision, 2026-12-18; §9.5.4, LIB-013). No previous/next buttons. Dismiss without changing position. | A |
| UX-006 | Contents | One full-screen book map: the nested TOC in publication order, read, current and unread chapters, the highlights under their chapters, and filters Everything, Chapters and Highlights; navigate to the correct location. In E-ink the map is paged, each page ending on a whole entry. | A |
| UX-007 | Highlights | The book map filtered to highlights: quotes and notes under their chapters; jump to passage, edit note, delete highlight. | A/I |
| UX-008 | Typography | Present bounded preferences and reset action; reflow without losing location or highlights. | A for persistence; native/reflow corpus pending |
| UX-009 | Sync settings | Choose provider, authorize, view status, trigger synchronization and disconnect. Provider setup is the Synchronization page of Settings (UX-017); the sync cloud in the library header and the reader's top bar is "Synchronize now", and the line under the header opens the status. | N |
| UX-010 | Conflict review | Present alternatives and explicit resolution without automatic destructive overwrite. | N (domain preserves versions) |
| UX-017 | Settings | Full-screen settings page from the library header: Synchronization, and Export with a menu for each export (§4.5). | N |
| UX-018 | Library view sheet | Group by, Sort by and order, beside the grid (§4.5). | N |
| UX-019 | Series folder | Folder card and full-screen series list (§4.5). | N |

### 4.3 Touch interactions and desktop equivalents

| Action | Mobile target | Linux equivalent | Status |
| --- | --- | --- | --- |
| Turn page | Tap left/right edge or horizontal swipe, respecting reading direction | Edge tap, keyboard arrows, focus-only Previous page and Next page buttons for screen readers | Edge taps and arrows implemented; swipe behavior/learning requires device tests |
| Reveal/hide controls | Tap central region | Click central region, Escape, or the focus-only Reading controls button | Implemented. The status line switches between time and pages left instead (owner decision, 2026-12-17) |
| Select text | Native long-press and selection handles; explicit highlight action | Mouse/keyboard selection and highlight action | Browser selection validated; mobile gestures unverified |
| Return to library | Temporary Library action; OS back behavior where appropriate | Library action | Explicit action implemented; native back integration pending |
| Open contents or highlights | Temporary action; accessible panel | Temporary action | Implemented |
| Exit panel | Close/dismiss; platform back gesture must not unintentionally exit book | Close/Escape | Partial |

**UX-011.** Navigation SHALL distinguish a selection gesture from a page turn. Links, selection handles and buttons SHALL NOT trigger unrelated navigation. In the paged layout the page SHALL hold still while text is selected, and SHALL turn only when an end of the selection is held at its first or last text. A canceled gesture SHALL NOT advance the reading position. At the first or last page, an extra navigation action SHALL NOT throw an unhandled error.

**UX-012.** Two tap presets (UI design bible §9.1). **Edges**, the default: the leading 18% of the visible page goes back, the trailing 18% goes forward and the centre toggles controls. **Forward anywhere**: the leading 18% goes back, a 15% band across the top toggles controls, and everything else goes forward. This is a baseline implementation detail, not an irrevocable interaction contract. Proposed refinement: tune zones, gesture thresholds and touch feedback using physical-device testing. Right-to-left navigation SHALL follow the publication's reading progression.

**UX-013.** The reader SHALL respect safe-area insets, orientation changes, resizing, virtual keyboards, system back gestures and screen-reader access. Transient controls SHALL remain usable on small displays without overlapping selected text or obscuring an unrecoverable action. Native system status/navigation bars may remain as required by OS policy; the minimal UI principle concerns application chrome.

**UX-014.** Controls SHALL have accessible labels, visible focus, sufficient contrast and appropriate touch targets. The owner adopted a minimum touch target of 48 CSS px for reader and library controls on every platform, with spacing to avoid accidental actions. Radio rows, ranges and textareas are covered: the radio box and dot and the range track and thumb keep their native size, and a textarea is at least 64 px high. Screen-reader and dynamic-text acceptance, and the target size on physical devices, must still be measured on each platform.

### 4.4 Typography and appearance

| Preference | Current default | Current bounds / choices | Persistence |
| --- | --- | --- | --- |
| Font family | Serif (bundled Literata, SIL OFL 1.1) | Serif, Sans (bundled Atkinson Hyperlegible Next, SIL OFL 1.1) or Original (the publisher's fonts); system fonts stand in if the bundled faces can't load | Device-local localStorage |
| Alignment | Justified, hyphenated in the book's language | Justified or Ragged right | Device-local |
| Text scale | 100% | 80–180%, UI increments 5% | Device-local |
| Line spacing | 1.65 | 1.2–2.2, UI increments 0.05 | Device-local |
| Paragraph spacing | As in the book | As in the book, or 0–2 times the text size, UI increments 0.25 | Device-local |
| Page margin | 24 CSS px | 12–48 px, UI increments 4 px | Device-local |
| Appearance | Paper, following the system | Paper or Night, plus Follow system | Device-local localStorage (`minima.appearance.v1`) |
| E-ink mode | Off | On or off, in Settings; draws Paper black on white and Night white on black | Device-local (`minima.appearance.v1`) |
| Status line | Time left in the chapter | Time or Pages; a tap on the status line switches | Device-local (`minima.status-line.v1`) |
| Page extras | All off | Chapter title at the top, clock, battery (where the WebView reports it) | Device-local (`minima.page-extras.v1`) |
| Tap zones | Edges | Edges or Forward anywhere (UX-012) | Device-local (`minima.page-extras.v1`) |

**UX-015.** Preference values SHALL be normalized before generating CSS. User input SHALL NOT inject arbitrary stylesheet content. A change SHALL reflow reflowable publications while preserving a logical locator, not a physical page number. Publisher-fixed layouts may restrict customization and should be identified without claiming full support.

**UX-016.** The appearance preference SHALL persist on the device and offer Paper (default) and Night. Follow system, on by default, SHALL switch between them with the OS colour scheme; choosing a theme by hand turns it off. E-ink mode, for e-paper panels, SHALL be a device-local setting of the Settings page, off by default and never detected or suggested; it draws Paper in pure black on white and Night as its inverse. Every colour of the page and the chrome SHALL come from the active appearance's tokens (UI design bible §4.1 and §5), with body text at least 7:1 and muted text at least 4.5:1; E-ink mode SHALL paint the chrome in pure black and white only. The Appearance panel SHALL be divided into pages that need no scrolling on a phone-sized screen, E-ink ones included, and leave enough of the text in view to show the effect of a change. Avoid decorative animation. OS accessibility overrides SHALL take priority over purely aesthetic defaults where feasible.

### 4.5 Settings, library view and series folders

**UX-017 (new, owner decision 2026-12-18) — Settings view.** The library header gains a `Settings` icon button (gear, 24 px line icon, accessible name `Settings`) after sync and import. It opens a full-screen settings page in the UI design bible §6.8 style (chrome tokens, plain form, full sentences), with a back action. Sections, in order:

1. **Synchronization** — today's UX-009 content (provider choice, authorization, folder, status, disconnect) moves here, on a page of its own behind one row (owner decision, 2026-12-27; UI design bible §6.8). It lists the clouds, one in use at a time, so that another can be added, and starts no run. The header sync icon stays: it shows the state and synchronizes on a tap; the line under it opens a small panel with the full status (§4.1).
2. **Export** (amended, owner decision 2026-12-27) — `Vault folder` (system picker; shows the folder name or `Not chosen`), then a row for the menu of each export below. The menu of an export that writes to the vault is disabled until a vault is chosen.
   - **Book note** — `Notes folder`, `Covers folder` (empty = do not export covers), `Note title template`, `Note template`.
   - **Book map** — `Canvas folder`, `Covers folder`, `Canvas title template`.
   - **Quotes** — `Quotes folder` (default: same as notes), `Quote title template`, `Quote template`.

3. **Display** — `E-ink mode` (UI design bible §8.1).
4. **Feedback** (owner decision, 2026-12-29) — `Send feedback`, one row without a section label. It opens an email to `apps@paolosantucci.com` in the email app, with the version of minima, the system and the device already written. The reader sees all of it and sends it; titles, highlights and notes are never in it. Nothing is sent by minima itself.
5. **Support** (owner decision, 2026-12-29) — `Support the project`, one row under the feedback one. It opens the Ko-fi page of minima in the browser of the device. A donation is free in its amount and unlocks nothing.

- Folder fields are relative-path text fields with a `Choose` button that opens the picker inside the vault where the platform allows. While one is typed, the folders the vault has are suggested, one level at a time (owner decision, 2026-12-26).
- Template fields are textareas (≥ 64 px, UX-014) with an expandable `Placeholders` list taken from §9.5, inline validation, and `Reset to default`.
- Changes save on input, with no Save button, matching the appearance panel.
- Persistence: a device-local native SQLite table `settings` (`key TEXT PRIMARY KEY`, `value TEXT` JSON) with no sync trigger and no outbox capture. The vault grant lives only on the native side. Browser preview uses `localStorage` `minima.settings.v1` and has no vault (download fallback).

**UX-018 (new, owner decision 2026-12-18) — Library view sheet.** The `Library · N books` heading row gains a trailing `View` button. It opens a sheet (UI design bible §6.3.1 pattern) with two radio groups, `Group by` (Author · Publication year · Title) and `Sort by` (Publication date · Author · Title), plus an order switch (Ascending · Descending). Changes apply immediately. These are view choices, so they sit beside the grid and not in Settings.

**UX-019 (new, owner decision 2026-12-18) — Series folder.** A folder card shows the cover of its first book over two 1 px offset frames (a stack), the series title (page serif, 13 px, two lines at most) and `N books`. Tapping opens a full-screen list in the grid style with a back action, the series title as heading, and the LIB-011 order. Long-press on a folder offers no actions.

## 5. Library and publication management

### 5.1 Import workflow

1. The user explicitly opens the import action and selects one or more EPUBs through the OS or browser file picker. The steps below run for each file, one file at a time.
2. The application reads the selected file without trusting the extension or external metadata alone.
3. Structural archive preflight and DRM/protection checks run before rendering.
4. SHA-256 is calculated over the exact original bytes; metadata is extracted through the publication engine.
5. The native repository verifies identity again and saves an immutable publication record, atomically where possible.
6. If an identical fingerprint exists, retain its existing record and reading state rather than add a duplicate.
7. Make the book's library thumbnail (LIB-003).
8. Stay in the library, list the new books and say what happened; on failure, surface a recoverable error and leave the library usable.

**LIB-017 (new, owner decision 2026-12-27) — Import stays in the library.** An import never opens a book, whether one file or several were chosen. While it runs, a notice names the file by its position (`Importing book 2 of 5…`) and the other library operations wait. A file that is refused, unreadable or not stored does not stop the files after it. At the end a toast counts the books added and those already in the library; if any file failed, a notice that stays until dismissed lists each one by file name with its reason (LIB-005).

**LIB-001 (amended, owner decisions 2026-12-18 and D18 2026-12-21).** Books enter the library in one way: **import** on a device. The EPUB is validated and stored locally. When sync is enabled, the next cycle uploads it as `minima-book-v1-<sha256>.epub` (§10.8) and its cover as `minima-cover-v1-<sha256>` (LIB-016). Other devices learn of the book from the journal. The sync folder is minima's own storage: minima never lists it and never reads a file it did not write there (D18). Discovery of files the user places in the folder (former LIB-008) is withdrawn.

The browser input supports `.epub`; mobile Files/SAF and Open With integrations remain to be implemented/verified. Import SHALL NOT require the original source file to remain accessible once a complete local copy has been saved.

**LIB-002 (amended 2026-12-21) — Identity.** Exact-byte SHA-256 is the publication identity, computed at import. Two imports of the same bytes are one book. A revised edition is a distinct publication; automatic annotation migration across editions is out of MVP unless separately approved. The provisional identity of discovered files (path, revision, size) and their linking (2026-12-18) are withdrawn with discovery (D18).

**LIB-003 (amended 2026-12-18).** Store title, author, original filename, fingerprint and immutable bytes. If title is unavailable, use a reasonable filename-derived title. Display extracted metadata as plain text, never raw HTML. Cover images are kept as **device-local thumbnails** (owner decision, 2026-12-18): when a book is imported, or first opened on a device that has no thumbnail of it, the WebView draws the EPUB's declared cover at most 240 × 360 px as JPEG and the native store keeps it in its own `cover_thumbnails` table (browser preview: the `covers` IndexedDB store), at most 256 KiB, keyed by fingerprint and only for a visible catalog book. Thumbnails are a cache: they are never exported or read by catalog queries, and a missing or failed thumbnail leaves the typographic cover (UX-002). Since 2026-12-21 a copy of the thumbnail is also uploaded as the book's cover object (LIB-016).

In addition to title, author, original filename and fingerprint, the catalog stores:

| Field | Source, first match wins |
|---|---|
| `authors[]` (display name + sort name) | `dc:creator` in document order; sort name from `opf:file-as` (EPUB 2) or a `file-as` refinement (EPUB 3); else derived as "Last, First" from the last whitespace-separated token |
| `titleSort` | `calibre:title_sort`, else a `file-as` refinement of the title, else the title |
| `published` | `dc:date` (EPUB 2 `opf:event="publication"` preferred), normalised to `YYYY`, `YYYY-MM` or `YYYY-MM-DD` |
| `series`, `seriesIndex` (placeholder `{{number}}`) | EPUB 3 `belongs-to-collection` with `collection-type` `series` and `group-position`; else `calibre:series` and `calibre:series_index` |
| `publisher`, `language` | `dc:publisher`, first `dc:language` |
| `isbn10`, `isbn13` | every `dc:identifier` (and `urn:isbn:` value) is tested; the first that validates as an ISBN-13 and the first that validates as an ISBN-10 are kept, hyphens and spaces removed. If only one form exists, the other is derived when the rules allow it (an ISBN-10 always has a 978 ISBN-13; a 979 ISBN-13 has no ISBN-10) |
| `subjects[]` (placeholder `{{genres}}`) | `dc:subject` in document order, trimmed, duplicates removed, at most 32 |
| `pages` | `schema:numberOfPages` meta property; else the number of entries in the EPUB's `page-list` navigation; else empty. Minima does not invent a page count: its own "pages left" depends on the screen and the type size |

`published` is the date the EPUB declares, often the edition's date rather than the first publication; the specification makes no stronger claim. A device that holds a book makes its own thumbnail. A book this device does not hold gets the cover object that the publishing device uploaded (LIB-016).

**LIB-004.** Catalog queries SHALL exclude publication BLOBs. Fetch only the requested publication when opening a book. Native SQLite already separates catalog metadata queries from binary reads. Browser preview may read legacy records one at a time; it is not the mobile production storage design.

### 5.2 Input validation limits

| Guard | Baseline value |
| --- | --- |
| Compressed EPUB file | Nonempty, at most 50 MiB |
| Declared expanded archive total | At most 200 MiB |
| Declared expanded entry | At most 32 MiB |
| ZIP entry count | At most 5,000 |
| Required entries | `mimetype`, `META-INF/container.xml` |
| MIME marker | Exactly `application/epub+zip` |
| Entry path checks | Reject leading `/`, backslashes, `..` path components and duplicates |
| Protection | Reject encrypted ZIP entries and names matching `encryption.xml`, `rights.xml`, `license.lcpl` |

These limits are current conservative implementation limits, not EPUB standard limits. The declared ZIP sizes do not independently guarantee safe decompression. Full conformance checks, actual expansion bounds, malformed archive corpus tests, archive parser hardening and validation of package/spine references remain necessary before claiming safe support for arbitrary untrusted EPUBs.

**LIB-005.** Reject a failed import without altering an existing valid book or its annotations. A failure SHALL be explainable as unsupported format/protection, malformed data, too large, unavailable file, insufficient storage or other recoverable error. A generic message is acceptable only when a more specific safe diagnosis is unavailable.

**LIB-006 (target).** Library management SHALL distinguish downloaded, available remotely, downloading, failed download, local cache eviction and globally removed states. Removing a local cached copy SHALL NOT publish a deletion tombstone or delete notes. Global removal SHALL require a distinct explicit confirmation and shall preserve conflict history. Neither cache eviction nor global deletion is available as a complete user flow at baseline. LIB-012 refines the user-facing states and LIB-013 defines the user-facing actions.

**LIB-013 (new, owner decision 2026-12-18) — Book actions.** A long press (touch), right-click or keyboard menu key (Linux) on a book card opens a sheet headed by the book's title, author and state. A tap still only opens the book, and no action buttons sit on the grid. The sheet offers, in this order:

| Action | Shown when | Effect | Safeguard |
|---|---|---|---|
| `Export…` | The book is supported | Opens the export sheet (§9.5.4). | None |
| `Edit details…` | The book is on this device | Opens the form that edits the metadata (LIB-021). | None before `Save` |
| `Mark as finished` / `Mark as unfinished` | The book is supported | Sets or clears the finished state (LIB-015). The reading position does not move. | None; each undoes the other |
| `Remove downloaded copy` | A local copy exists and a remote copy is known | Evicts the local file only (LIB-006). Highlights, notes and progress stay; the card shows `Not on this device` again. | None; opening the book downloads it again |
| `Clear highlights and notes` | The book has at least one | Publishes a tombstone for every highlight and note of the book (ANN-004). Reading progress stays. | Confirmation that states the counts, for example `Clear 42 highlights and 7 notes on all devices?` |
| `Remove from library` | Always | Removes the book from the library on every device: publishes a book tombstone (SYN-027) and evicts local copies. No remote object is deleted (FR-16; owner decision OD-3, 2026-12-21); LIB-018 deletes the files on request. Highlights and notes are kept in the journal history but are no longer shown. | Confirmation naming the book (LIB-006) |

The two destructive actions come last, set apart and in the danger colour. Removed books are listed under Settings → Synchronization → `Books in the cloud` (`Removed books` while no cloud is in use), each with `Restore`, which clears the tombstone so that the book is live again on every device after their next synchronization. Series folders offer no actions (UX-019).

**LIB-014 (new, owner decision 2026-12-18) — Reading progress on the cover.** Each book card shows how much of the book has been read, as a quiet signifier and never as a number:

| State | Signifier | Accessible name adds |
|---|---|---|
| Not started (no progress, not finished) | nothing | nothing |
| In progress | a thin bar under the cover, filled to the fraction read | `42% read` |
| Finished (LIB-015) | a check mark in the cover's leading bottom corner; no bar | `finished` |

- The fraction is the `fraction` of this device's progress for the book; if the book was never read on this device, of the progress entity with the latest `readAt` (§10.4). It is stored with the progress, so a book that is not on the device shows it too.
- No percentage, streak, count or goal is displayed (product vision NG1). The Continue reading card is unchanged. Series folders show no progress.
- The availability signifier (LIB-012) keeps the trailing bottom corner, so the two never overlap.

**LIB-020 (new, 2026-12-26) — Copies of one book.** The identity of a book is the SHA-256 of its file (LIB-003), so the same book saved twice, for example with another cover or edited metadata, is two books. Books on the shelf with the same title and authors, ignoring case, accents, punctuation and the order of names, and not two volumes of one series, are offered as copies. On a copy that is on this device the book actions offer `Merge with the other copy`. After confirmation the highlights and notes of the other copies move to the kept one, which also takes the finished mark and, only when it has no reading position, the last one of the others; then the other copies are removed as with `Remove from library`. A highlight is placed by its locator when that still names its text, otherwise by its text. If one has no place in the kept copy, or has two unresolved versions, nothing is changed. Nothing is merged without the reader's confirmation, because two editions can share a title.

**LIB-021 (new, owner request 2026-12-28) — Editing the metadata.** `Edit details…` in the book actions opens a form with the title, the authors, the year, the series and the number of a book on this device. `Save` writes only the fields that changed; closing the form discards them.

- The authors follow Calibre's notation: one field, names separated by `&`, and `&&` for an ampersand inside a name. A name keeps its sort name while it is unchanged; a new one gets the derived one.
- The title is required. The year has four digits and replaces a full publication date; a year that is not touched keeps it. The number may have decimals, with a comma or a point, and exists only inside a series.
- The EPUB file is never changed, because its bytes are the identity of the book (LIB-003). An exported or downloaded file therefore keeps its original metadata.
- The edit reaches the other devices with the next synchronization. Edits of one book made on two devices before they synchronize are versions of the book, and the reader chooses one (SYN-025); both show the year, series and number.

**LIB-018 (new, owner decision 2026-12-27, amends OD-3) — Books in the cloud.** Settings → Synchronization → `Books in the cloud` lists the books of the sync folder by title, with whether each is on this device, and the removed books. It is built from the journal, never from a listing (D18). `Delete forever`, for one removed book or all, deletes the files of the book from the folder after a confirmation. A book that another device restored meanwhile is kept. These cleanups are the only actions that delete remote objects.

**LIB-019 (new, owner decision 2026-12-27) — Starting the cloud over.** For a cloud that nothing else repairs, `Start over from this device` rebuilds it from the books, highlights and notes this device holds, after a confirmation that counts the books that are only in the cloud and the removed books that can no longer be restored. Any other device then stops synchronizing, writes nothing and asks what to keep: its own books, added to the cloud, or those of the cloud.

**LIB-015 (new, owner decision 2026-12-18) — Finished books.** A book is *finished* when the `finished` entity is live (§10.4). It becomes finished automatically when the reader turns forward past the last page of the book, and by hand with `Mark as finished` in the book actions (LIB-013), placed after `Export…`. A finished book offers `Mark as unfinished` instead, which publishes the tombstone. Neither action moves the reading position or asks for confirmation: each undoes the other. The state synchronizes like any other entity; if one device marks a book finished while another marks it unfinished, finished wins.

**LIB-007 (proposed).** Provide a lightweight library search and sorting by title, author and recent reading. These are library-level conveniences, not permanent reader controls. A detailed catalog design, covers and collections require product approval. They must not block core mobile release work unless accepted into MVP.

### 5.3 Publication availability states

Target transitions: `remote-only → downloading → available locally`; a failed download returns to `remote-only` with retryable error. A downloaded book may be evicted to `remote-only` only when recoverable remote bytes have been verified or when the user explicitly accepts the consequences of deletion. A local-only book must never be treated as an expendable cache entry. Metadata and annotations remain independently available where possible. Physical remote object garbage collection is out of scope until the retention and multi-device protocol is defined.

### 5.4 Library views and availability

**LIB-008 (withdrawn 2026-12-21, D18).** Remote discovery of files the user places in the sync folder. minima never lists the folder.

#### 5.4.1 Covers of books not on this device

**LIB-009 (withdrawn 2026-12-21, D18).** Metadata extraction of discovered files over HTTP range requests. Replaced by LIB-016.

**LIB-016 (new, owner decision OD-1, 2026-12-21) — Cover objects.** The cover of a book travels with the library, so a book that is not on this device still shows its cover.

- **Upload.** A device that holds a book and its thumbnail (LIB-003) uploads the thumbnail bytes as `minima-cover-v1-<sha256>`, create-only, after the book's EPUB object is verified. A create conflict means the cover is already there. A failed cover upload never blocks publication or the journal: the cover is not referenced by the journal and is tried again at a later synchronization.
- **Download.** A synchronization downloads the cover objects of live journal books that this device does not hold and has no thumbnail for, by name only, at most 200 per run, and stores them as the device-local thumbnail. A missing object is remembered and asked again at most once a day (owner decision 2026-12-22).
- **Validation.** At most 256 KiB; JPEG, PNG or WebP, checked by magic bytes and decoded by the same rule as a local thumbnail. An invalid object is ignored and the typographic cover stays.
- **Limits.** One object per book identity, immutable. No listing, no repair and no deletion: `Remove from library` leaves the cover object, like the EPUB object.
- Device-local records of what was uploaded, confirmed or found missing are kept per destination scope, never in the journal.

#### 5.4.2 Grouping and sorting

**LIB-010 (new 2026-12-18; supersedes the sorting part of LIB-007).** The library grid can be **grouped** and **sorted**. Both choices are the user's and persist on the device (`minima.library-view.v1`, not synced).

| Grouping | Group key | Group order | Default |
|---|---|---|---|
| Author | sort name of the **first** author | A → Z by sort name; `Unknown author` last | **yes** |
| Publication year | `published` year | newest first; `Unknown year` last | |
| Title | first letter of `titleSort`, after removing diacritics: `A–C`, `D–F`, `G–I`, `J–L`, `M–O`, `P–R`, `S–U`, `V–Z`; anything else under `#` | A–C … V–Z, then `#` | |

| Sort (within a group) | Key, then tie-breakers | Default |
|---|---|---|
| Publication date | `published` ascending, then `titleSort`; undated books last | **yes** |
| Author | first author sort name, then `published`, then `titleSort` | |
| Title | `titleSort`, then first author sort name | |

- Each sort can be reversed (Ascending / Descending). Default: ascending.
- Comparison uses the device locale's collation, case- and accent-insensitive (`Intl.Collator` with `sensitivity: 'base'`).
- Group headings are plain text in the UI design bible §6.6 heading style.
- Continue reading stays above the groups, unchanged.
- The grid heading `Library · N books` counts books, not folders.

#### 5.4.3 Series folders

**LIB-011 (new, owner decision 2026-12-18).** Books whose `series` values match (case- and accent-insensitive, trimmed) form a series.

- A series is shown as a **folder** only when the library holds **two or more** of its books. A series with a single book shows that book as an ordinary cover.
- The folder sits in the group of its book with the **lowest series position**, and sorts among the other cards by that book's sort key.
- Inside the folder, books are ordered by `seriesIndex` ascending. Books without an index follow, by `titleSort`. Equal indexes are ordered by `titleSort`.
- Remote-only books count toward the two-book threshold and carry their own signifier inside the folder.

#### 5.4.4 Availability and first-open download

**LIB-012 (new 2026-12-18; refines LIB-006, SYN-026).** Opening a book that is not on the device **is** the explicit download request. No separate download step exists.

| State | Cover signifier (bottom trailing corner) | Tap |
|---|---|---|
| On this device | none | opens the book |
| Not on this device | cloud icon | downloads, verifies, then opens |
| Downloading | cloud icon inside a determinate progress ring | cancels after confirmation-free toast `Download cancelled` |
| Download failed | cloud icon with `!` | retries |

- Download fetches `minima-book-v1-<sha256>.epub`, verifies size, SHA-256 and the full §5.2 preflight, then installs through the existing guarded selected-download path (§10.8, SYN-023). It never goes through ordinary import.
- Offline, a not-on-device book explains: `This book isn't on this device yet. Connect to download it.` Nothing else changes.
- The cover's accessible name includes its state (for example "Il nome della rosa, Umberto Eco, not on this device").
- If the book's object is missing at the provider (someone removed it from the folder), the download fails with the existing failure notice and the card offers a retry. minima runs no listing and no repair pass for it (owner decision OD-4, 2026-12-21).

---

## 6. Reading engine and navigation

**READ-001.** The rendering engine SHALL open the supported EPUB, render its spine in reading order, resolve internal links and TOC targets, and provide paginated navigation. The implementation uses the pinned foliate-js revision `78914aef4466eb960965702401634c2cb348e9b1` behind `ReaderEngine` in `src/lib/engine.ts`. PDF support is intentionally stubbed out in the preparation script.

**READ-002.** Store logical positions as EPUB CFI where supported, never solely as a page index or screen offset. Physical pagination depends on viewport and typography. On reopening, resolve the saved location before returning control to the user; if invalid, fall back to a safe location and report the issue without silently discarding the original recovery data. Fallback/repair behavior requires a dedicated test corpus.

**READ-003.** The renderer SHALL expose relocation events, document load, text selection, internal navigation and annotation drawing through an adapter boundary. The UI SHALL not depend on Foliate internals beyond this boundary. Closed shadow roots are expected; browser integration tests access publication frames through Playwright frame enumeration.

**READ-004.** A TOC may be nested, incomplete or absent. Render available hierarchy, keep links internal, tolerate malformed entries and avoid navigating outside the publication without explicit policy. The baseline prevents external-link navigation; the MVP may retain that conservative policy. Opening external links in the system browser would require explicit confirmation and URL scheme allowlisting.

**READ-005.** Book reopening, rapid page turns, orientation changes and appearance changes SHALL prevent stale async callbacks from writing state for a closed or different book. Existing navigation serialization and location version checks provide a starting point. Add lifecycle and race tests on native platforms.

**READ-006.** Dispose publication resources, event listeners, blob URLs where owned and document references when closing or replacing a book. Repeated open/close operations SHALL not cause unbounded memory growth. A publication failure must not terminate the application.

**READ-007 (target).** Define an engine-neutral versioned locator envelope for future alternative rendering/DRM engines. Proposed representation: locator type, version, opaque CFI, spine identity, optional surrounding text and fallback progression. Current persistence stores a CFI string only; do not change the persisted representation without migration/versioning.

### 6.1 Reading acceptance scenarios

- Given a valid multi-chapter EPUB, opening it displays publication text and chapter time. No persistent reader toolbar is visible.
- Given a saved position, reopening after process termination returns to the corresponding passage; increasing text size does not reset to chapter start.
- Given an internal TOC target with a fragment, selection jumps to that fragment; an external URL does not navigate the application shell.
- Given an invalid locator, the reader remains usable and a recoverable fallback is applied.
- Given rapid opening of book B after book A, no delayed event from A changes B's position, notes or status indicator.

## 7. Reading time and adaptive pace

### 7.1 Remaining-time algorithm

**TIME-001.** The status indicator SHALL estimate the time from the current visible reading position to the end of the current logical chapter, not the remaining time of the entire book. It SHALL not imply exact duration. Baseline English strings are `N min left in chapter`, `End of chapter`, and `Chapter time unavailable`.

The baseline computation uses:

```text
remainingMinutes = ceil(remainingReadableWords / estimatedWordsPerMinute)
```

Zero remaining words produces zero minutes. Invalid or unavailable ranges produce an unavailable estimate rather than a fabricated value. The default pace is 225 words/minute. Positive finite speeds are required by the base arithmetic; adaptive pace and persistence enforce the narrower range below.

### 7.2 Logical chapter boundaries

**TIME-002.** Derive ordered boundaries from primary TOC entries. When a parent entry lacks its own target, consider its nested entries. Resolve fragment anchors within the publication spine to word offsets. Sort and deduplicate boundaries. Exclude non-linear sections where appropriate. A chapter can end inside the current XHTML file or include several subsequent linear spine sections. In the absence of a usable containing chapter, fall back to the current section's remaining words.

For current position `(section, word)` and the next valid chapter boundary:

- Same section: use the nonnegative difference between boundary word offset and current offset, bounded by the section remainder.
- Later section: add current remainder, complete intervening linear sections and the prefix of the boundary section.
- No later boundary: continue to the end of the linear spine, subject to a usable containing boundary.

Count readable text rather than bytes. Ignore script, style, noscript and template elements and separate block-level text. Cache section counts; detached-document parsing must not execute publication scripts. Reject stale async estimates when navigation changes. A whitespace-based tokenizer is currently used; language-specific segmentation for CJK and other languages is a known limitation.

### 7.3 Adaptive reading speed

**TIME-003.** Maintain a pace estimate per publication. A deliberate forward page turn within one spine section is eligible only when its observed word and time deltas pass the following bounds:

| Parameter | Value |
| --- | --- |
| Initial or invalid saved pace | 225 wpm |
| Minimum and maximum accepted estimated/sample speed | 60–800 wpm |
| Sample elapsed time | 8–180 seconds |
| Sample word delta | 30–1,200 words |
| New sample weight | 0.2 |

```text
sampleWpm = wordsAdvanced * 60 / elapsedSeconds
newEstimate = round(previousEstimate * 0.8 + sampleWpm * 0.2)
```

A 300-word passage read in 60 seconds updates the default 225 wpm to 240 wpm. Reverse turns, jumps, section changes, repeated positions and invalid samples do not teach the estimate. Visibility changes, blur, selection, menus and appearance changes reset sample state. Use monotonic elapsed time (`performance.now()`), not wall-clock timestamps, for measurements. Current swipe-based learning is deferred. This estimates behavior, not actual attention.

**TIME-004 (target).** Native suspend/resume and screen lock SHALL reset sampling. A configurable or explicitly resettable pace MAY be added after product review; it must not disrupt the minimal status display. Sync SHALL preserve per-device progress and pace rather than merge by farthest page. Any cross-device pace choice requires documented policy.

### 7.4 Acceptance examples

| Input | Expected result |
| --- | --- |
| 1,800 words at 225 wpm | 8 minutes |
| 500 words at 225 wpm | 3 minutes |
| 0 words | End of chapter |
| Missing usable range | Time unavailable |
| Current section remainder 80 words, next section 100, boundary prefix 40 | 220 words |
| 300 words in 1 second | Ignore sample |
| Forward 300 words in 60 seconds from 225 wpm | 240 wpm |
| Reading interrupted by backgrounding | Reset sample; no idle-time learning |

## 8. Highlights and personal notes

**ANN-001.** The user SHALL be able to select a passage and explicitly save a highlight. Store a stable UUID, CFI range, section, chapter label, text offset, quoted text, optional personal note and creation time. Reject collapsed/empty selections. A same-CFI repeat currently does not create a duplicate in the active book. The selection interaction must be validated on iOS and Android.

**ANN-002.** Highlights SHALL be rendered when their section becomes visible, including after process restart and typography reflow. Selecting a stored highlight SHALL open its reading location or show a recoverable unresolved-locator state. Existing Foliate overlays and CFI annotations implement the initial drawing behavior.

**ANN-003.** The user SHALL be able to view highlights and edit notes while preserving quotation text and identifier. Notes are plain application text with Markdown interpretation during export. Editing notes SHALL remain offline-capable and durably persisted. Changes currently queue full reading-state snapshots; explicit flush/lifecycle guarantees and error retry need native tests.

**ANN-004.** Deleting a highlight SHALL remove it from the visible list and renderer, preserve unrelated highlights and create a tombstone in the sync journal when the previously observed version is captured. An offline deletion must not be resurrected by replay of an ancestor operation. Concurrent edit/delete must remain a conflict, not choose deletion or edit automatically.

**ANN-005 (target).** On remote conflict, expose both versions, identify the affected quote and source/device information if available, and offer keep local, keep remote, merge manually or delete as applicable. A resolved operation SHALL identify all explicitly reviewed conflicting parents. Stale conflict dialogs SHALL NOT accidentally resolve versions that arrived after they opened.

**ANN-006 (proposed).** Preserve an unresolved annotation if its locator no longer resolves. Provide a clear unresolved state and a future re-anchor action. Do not silently relocate to a guessed passage. A future versioned text-context locator may improve recovery.

## 9. Obsidian and Markdown export

### 9.1 Output contract

**OBS-001 (amended, owner decision 2026-12-18).** A **new** note's file name comes from the note title template (default `{{title}} - {{author}}`). A name that is taken by a file with a different `minima_id` gets ` (2)`, ` (3)` … Names are sanitized for portable file systems (no path separators, control or reserved characters) and bounded to 120 UTF-8 bytes before the extension. The SHA-256 suffix is no longer part of the name; notes created before this change keep their names. Each publication keeps one stable Markdown note identity, `minima_id` in the frontmatter (OBS-015). The user may rename or move the note inside the notes folder.

**OBS-002.** A new managed note SHALL include YAML frontmatter containing at least `minima_id`, a heading, and an owned highlight region. Highlights SHALL be ordered by section, text offset and stable ID as a deterministic tie-breaker. Each quote uses Markdown blockquote syntax; each highlight carries `<!-- minima:<uuid> -->`. Personal notes authored in Minima accompany their corresponding highlights.

Amended 2026-12-18: a new note is rendered from the note template. Default, equivalent to today's output plus a cover:

```markdown
---
title: "{{title}}"
authors: {{authors}}
year: {{year}}
publisher: "{{publisher}}"
pages: {{pages}}
genres: {{genres}}
series: "{{series}}"
number: {{number}}
isbn: "{{isbn}}"
isbn13: "{{isbn13}}"
cover: "{{cover}}"
minima_id: "{{minima_id}}"
type: book
---

# {{title}}

{{highlights}}
```

`minima_id` is mandatory: if the template's frontmatter lacks it, Minima adds it; if the template has no frontmatter, Minima adds one holding only `minima_id`. A template without exactly one `{{highlights}}` line cannot be saved.

Illustrative file structure (digest and UUID are placeholders, not actual generated values):

```markdown
---
title: "Example Book"
author: "Example Author"
minima_id: "<64-character SHA-256>"
type: book
---

# Example Book

<!-- minima-begin:v1:<book SHA-256>:<body SHA-256> -->
## Chapter One

<!-- minima:<highlight UUID> -->
> A selected passage.

A personal note written in Minima.

<!-- minima-end:v1 -->

## My own reflections

This is user-owned content outside the managed region.
[[Related concept]]
```

### 9.2 Merge semantics

**OBS-003.** For an existing managed note, detect exactly one valid begin/end marker pair, verify the embedded publication identity and hash the existing managed body. The hash uses SHA-256 over UTF-8 after CRLF-to-LF normalization. If the body checksum differs, refuse the update. Never assume that user modifications inside the managed region may be discarded.

**OBS-004.** When merging an unmodified managed region, replace only that region with the deterministic current highlight representation; preserve all bytes outside the region to the extent represented by valid UTF-8, including custom frontmatter, headings, links, notes, BOM and line endings. Preserve the region's existing line-ending style. If output is identical, do not rewrite the native file.

**OBS-005.** Unknown notes, legacy snapshots without markers, duplicate/malformed markers, incorrect publication identity, edited managed bodies, invalid UTF-8 and notes over the applicable 8 MiB update limit SHALL fail safely. The original note remains untouched. A user can move manual changes outside the owned region or create a new managed note and copy personal content. No destructive automated legacy conversion is approved.

**OBS-006.** The ownership marker mechanism SHALL resist delimiter injection from quoted/user note content. Baseline export escapes managed-marker-like text in personal notes and quotes passages as blockquotes. Adversarial Markdown, duplicate marker and embedded HTML cases require regression testing; exported personal Markdown must be treated as user content, not app instructions.

### 9.3 Export surfaces and native file safety

| Mode | Current behavior | Target |
| --- | --- | --- |
| Export Markdown | Browser-style new download | Reliable native Save/Share workflow on mobile and desktop |
| Update Markdown copy | Select existing UTF-8 `.md`, merge and download a copy; original unchanged | Same safe portable fallback on mobile |
| Save to vault | Desktop-only native save dialog; guarded replacement | Native user-authorized location access where supported, explicit fallback otherwise |

**OBS-007.** Desktop native code SHALL accept a user-selected file, not an arbitrary untrusted path supplied by JavaScript. The implementation uses a one-use selection token, a size-bounded read, symlink/regular-file checks, a temporary file in the same directory and a final comparison of original content before replacement. New files use a no-clobber create. Existing permissions are preserved where possible. A small external-writer race remains between final comparison and rename; this is not a true filesystem CAS. Document the limitation and test competing writers. Amended 2026-12-18: Writes go only inside the granted vault, using the existing guarded write: a no-clobber create for new files, and for updates a bounded read, a final comparison and a same-directory temporary file. The JavaScript side names a destination by its setting key and a sanitized file name, never by an absolute path.

**OBS-008.** Mobile SHALL offer a native document export/share mechanism suitable for saving to a vault or a user-accessible location. iOS security-scoped access and Android persisted content URI permissions require OS-specific implementations. If direct vault update is impossible or the permission is revoked, provide a safe updated copy and explain how to replace the original. Do not request broad filesystem access merely to simplify integration. Amended 2026-12-18: without a vault grant, the existing behaviour is the fallback: the desktop save dialog, and on mobile the share sheet with the file.

**OBS-009 (promoted from proposed to required, owner decision 2026-12-18).** In Settings the user grants the **vault folder** once:

- Linux: native folder chooser; the native side stores the path, the WebView sees only its display name.
- Android: Storage Access Framework tree URI with a persisted permission.
- iOS: document picker in folder mode with a security-scoped bookmark.

Every destination (notes, note covers, canvases, map covers, quotes) is a **relative path** inside the vault: no leading `/`, no `..`, no empty segment, each segment sanitized with the OBS-001 rules. Missing folders are created on first write. Grants and paths are device-local and never synced. A revoked or stale grant yields the `denied` outcome and asks the user to choose the vault again; no export silently falls back to another location.

### 9.4 Acceptance criteria

| Test | Expected outcome |
| --- | --- |
| Export twice with unchanged annotations | Identical content; no duplicate quote |
| Add/edit/delete a highlight | Managed region changes; unrelated manual text preserved |
| Add Obsidian properties, backlinks and manual notes | They survive update exactly |
| Edit inside the managed region | Conflict returned; file not rewritten |
| Select another book's note | Refused |
| CRLF, BOM and Unicode title | Valid UTF-8 output; outside-region content preserved |
| Existing destination changes during operation | Refuse if detected; never silently retry over changed content |
| Mobile share/save canceled | No error that implies successful export; reader remains usable |

### 9.5 Templates, note lookup, covers, canvas and quotes

**OBS-010 (new, owner decision 2026-12-18).** Templates use `{{name}}` placeholders. An unknown placeholder is rejected when the template is saved, with an inline error naming it. `\{{` writes a literal `{{`. A placeholder with no value renders as an empty string. Inside YAML frontmatter, a value is escaped for a YAML double-quoted string. In a file name, it is sanitized per OBS-001. In the body, it is plain text with marker escaping (OBS-006).

| Placeholder | Value | Note | Canvas | Quote |
|---|---|:-:|:-:|:-:|
| `{{title}}`, `{{subtitle}}` | title; subtitle if declared | ✓ | ✓ | ✓ |
| `{{authors}}` | **list** of the authors' display names, in the book's order | ✓ | ✓ | ✓ |
| `{{author}}` | the same names joined with `, ` (for titles and running text) | ✓ | ✓ | ✓ |
| `{{author_sort}}` | first author's sort name | ✓ | ✓ | ✓ |
| `{{year}}`, `{{published}}` | publication year (digits); full declared date | ✓ | ✓ | ✓ |
| `{{publisher}}`, `{{language}}` | as stored | ✓ | ✓ | ✓ |
| `{{pages}}` | number of pages the EPUB declares (digits), empty if it declares none (LIB-003) | ✓ | ✓ | ✓ |
| `{{genres}}` | **list** of the book's subjects | ✓ | ✓ | ✓ |
| `{{series}}`, `{{number}}` | series name; position in the series (digits, may be decimal such as `1.5`) | ✓ | ✓ | ✓ |
| `{{isbn}}`, `{{isbn13}}` | ISBN-10 and ISBN-13, digits (and a final `X`) without hyphens | ✓ | ✓ | ✓ |
| `{{minima_id}}` | SHA-256 identity | ✓ | ✓ | ✓ |
| `{{cover}}` | vault-relative path of the exported cover, empty if none | ✓ | ✓ | |
| `{{export_date}}` | local date `YYYY-MM-DD` | ✓ | ✓ | ✓ |
| `{{highlights}}` | the managed highlights block (required, once, on its own line, outside frontmatter) | ✓ | | |
| `{{quote}}` | the passage as a Markdown blockquote (every line prefixed `> `) | | | ✓ |
| `{{note}}` | the personal note, Markdown | | | ✓ |
| `{{chapter}}` | chapter label | | | ✓ |
| `{{highlight_id}}` | highlight UUID | | | ✓ |
| `{{created}}` | highlight creation, local `YYYY-MM-DD HH.mm` | | | ✓ |

**Lists and links (owner decision, 2026-12-18).** `{{authors}}` and `{{genres}}` are list placeholders.

- When a list placeholder is the **whole value of a frontmatter key** (`authors: {{authors}}`), it renders as a YAML block sequence: one item per line, indented two spaces, each a double-quoted string. Obsidian reads it as a list property. An empty list renders `[]`.
- Anywhere else (the body, a title template, inside a quoted value) it renders the items joined with `, `.
- The modifier `|link` wraps each item in an Obsidian wikilink: `{{authors|link}}` gives `"[[Marco Moretti]]"` per item. It is accepted on `authors`, `genres`, `series`, `publisher` and `cover` (for `cover` the link is to the file name). Inside a link the characters `[`, `]`, `|`, `#`, `^` and line breaks are removed from the item. An empty value renders nothing, never `[[]]`.
- `{{year}}`, `{{pages}}` and `{{number}}` render digits only, so they can stand unquoted in frontmatter and become number properties. ISBNs should be quoted in the template, because an ISBN-10 can start with `0` or end with `X`.

Example. For a book by Marco Moretti, Giovanni de Matteo and Sandro Battisti, `authors: {{authors}}` renders:

```yaml
authors:
  - "Marco Moretti"
  - "Giovanni de Matteo"
  - "Sandro Battisti"
```

and `authors: {{authors|link}}` renders:

```yaml
authors:
  - "[[Marco Moretti]]"
  - "[[Giovanni de Matteo]]"
  - "[[Sandro Battisti]]"
```

Title templates are single-line. The rendered name is ≤ 120 UTF-8 bytes before the extension. An empty result falls back to the filename-derived title (LIB-003).

**OBS-015 (new, owner decision 2026-12-18) — Finding an existing note.** Minima looks for the book's note in this order:

1. The device-local remembered relative path for the book, if the file there still has the matching `minima_id`.
2. A scan of the notes folder and its subfolders, bounded to 5,000 `.md` files and to the first 16 KiB of each, for frontmatter `minima_id` equal to the book's.

If exactly one note is found, it is merged under the unchanged OBS-003 to OBS-006 rules, and its file is never renamed. If none is found, a new note is created. If more than one is found, the export is `refused` with `Two notes claim this book. Keep one and export again.` Changing a template never rewrites existing notes.

#### 9.5.1 Covers

**OBS-011 (new, owner decision 2026-12-18).** When a cover folder is set, export writes the EPUB's declared cover image, at original resolution and ≤ 5 MiB, as `<rendered title>.<ext>`. The extension comes from the magic bytes (JPEG, PNG, WebP or GIF). The note and the map each have their own cover folder; when both point to the same folder, one file serves both. An existing file with identical bytes is `unchanged`. An existing different file is **kept**, because the user may have replaced it. `{{cover}}` then points to that file. The book must be on the device to export (true whenever it is open).

#### 9.5.2 Book map as canvas

**OBS-012 (new, owner decision 2026-12-18) — Output.** `Export map` writes a JSON Canvas 1.0 file (`.canvas`) into the canvas folder, named by the canvas title template (default `{{title}} - Map`). It is a radial **mind map**:

- **Centre:** one text node holding `![[{{cover}}]]` (when a cover was exported), the title as a heading and the author.
- **Ring 1:** the top-level TOC entries, with or without highlights, in reading order, clockwise from 12 o'clock.
- **Ring 2 and further:** nested TOC entries, with or without highlights, attached to their parent entry.
- **Highlights:** one text node per highlight: the passage in italics, then the personal note, then a link back as `minima` text, not a URI. Each is attached to the deepest TOC entry that contains it and placed outward from it.
- **Edges:** parent → child, `toEnd: "none"`, sides chosen by angle. No preset colours; Obsidian's theme applies.
- **Layout:** a deterministic radial tree. Each node gets an angular sector proportional to the number of highlights beneath it, where a chapter without any counts as one. Ring radii grow with the widest card on the inner ring. Highlight cards are 400 px wide, with height estimated from text length. A first export has no overlapping Minima nodes.
- Every TOC entry has a node (owner decision, 2026-12-27; before, chapters without highlights were omitted). Only an entry with neither a title nor anything beneath it is left out. A book without highlights exports the centre node and its chapters.

**OBS-013 (new, owner decision 2026-12-18) — Re-export.** Minima nodes and edges use ids `minima:<kind>:<key>:<h>`. `kind` is `book`, `toc` or `hl`. `key` is the book SHA-256, the TOC href or the highlight UUID. `h` is the first 16 hex digits of SHA-256 over the text Minima generated for that node. On re-export Minima reads the existing file (≤ 8 MiB, valid UTF-8 JSON) and:

| Existing element | Action |
|---|---|
| No `minima:book:<this book>` node, another book's `minima:book` node, or JSON invalid | `refused`; the file is untouched; the user can export to a new file |
| Minima node whose text still hashes to `h` (unedited) | text updated to current content, id renamed with the new `h` (every edge referring to it follows), **position, size and colour kept** |
| Minima node whose text was edited | left exactly as it is; reported as kept |
| Unedited Minima node whose highlight or chapter no longer qualifies | removed with the edges that touch it |
| Edited node whose highlight was deleted | kept |
| New highlight or chapter | added in free space in its parent's sector, with its edge |
| User node or edge (id without `minima:`), unknown fields | preserved byte-for-byte in meaning; key order may change |

The id of an edge is `minima:edge:<kind>:<key>`, with the kind and key of its child and no `h`, because an edge holds no text. An edge the user deleted is not drawn again. The canvas is found as in OBS-015, by its `minima:book` node: the remembered path, then the canvas folder and its subfolders (5,000 `.canvas` files, 8 MiB each); two canvases of one book are `refused`.

Output is deterministic for the same input. Identical output does not rewrite the file. Replacement uses the OBS-007 guarded write. The outcome reports added, updated, kept-because-edited and removed counts in one toast line, for example `Map updated · 3 added · 1 kept as you edited it`.

#### 9.5.3 Quote export

**OBS-014 (new, owner decision 2026-12-18).** The selection bar (UI design bible §6.4) gains `Export quote`, a 48 px icon action using the Export icon.

- On a **selection** it saves the highlight first (same rules as `Highlight`, including overlap merge), then exports it. On an **existing highlight** it exports that highlight.
- **Linux:** writes a new note into the quotes folder (default: the notes folder) using the quote title template (default `{{title}} - {{created}}`) and the quote template. The write is create-only; a taken name gets ` (2)` and so on. A quote note is a snapshot: Minima never updates it later. Toast: `Quote saved`. Without a vault grant, the save dialog opens (OBS-008).
- **iOS and Android:** open the system share sheet with the rendered note as text **and** as a `.md` file named by the quote title template. A dismissed sheet is `cancelled` and shows nothing. The OS usually does not report whether a share succeeded, so no success toast is shown.
- Default quote template:

```markdown
---
title: "{{title}}"
author: "{{author}}"
chapter: "{{chapter}}"
minima_id: "{{minima_id}}"
minima_highlight: "{{highlight_id}}"
type: quote
---

{{quote}}

— {{author}}, *{{title}}*

{{note}}
```

- Key: `E` exports the active selection or highlight (UI design bible §6.4 keys).

#### 9.5.4 Export sheet (UI design bible §6.2, §6.3.1)

Export acts on the whole book, so it is not a reading-toolbar item (owner decision, 2026-12-18). One `Export` button in the book map header (UX-006) opens the export sheet, and `Export…` in the library book actions (LIB-013) opens the same sheet. `Export quote` (OBS-014) stays on the selection bar because it acts on the passage in view.

The export sheet lists, where supported: `Save to vault` (note), `Export map`, then the existing fallbacks. With a vault grant, `Save to vault` and `Export map` write directly with no dialog. Every action returns the existing typed `ExportOutcome`.

---

## 10. Synchronization architecture and requirements

### 10.1 User-visible contract

Synchronization is an opt-in, local-first feature, not a prerequisite for reading. A user selects Dropbox or WebDAV, authorizes access to a dedicated folder and explicitly enables synchronization. Both providers SHALL be supported in the MVP. Supporting both does not imply synchronizing the same library to both simultaneously; one active provider per library is the proposed default. The user shall be able to read an existing local book while a provider is offline, unavailable, unauthorized or rate-limiting requests.

| ID | Requirement | Baseline |
| --- | --- | --- |
| SYN-001 | Keep EPUB bytes, catalog metadata, highlights, notes and reading positions consistent across authorized devices, and the cover objects of LIB-016. | P: protocol and adapters exist; end-to-end integration absent |
| SYN-002 | Preserve local changes across process termination, network failure and restarts. | A for transactional staging; P for full orchestration |
| SYN-003 | Transfer immutable book bytes separately from versioned changes. Never sync the database file. | A for domain contracts; binary network transport absent |
| SYN-004 | Never replace unseen concurrent edits by timestamp or arbitrary device order. | A for journal heads; UI resolution absent |
| SYN-005 | Use conditional remote writes and bounded retries. | A for journal engine and mocked providers |
| SYN-006 | Allow selective download and offline access to cached books; opening a book is the download request (LIB-012). | N for remote catalog and selective download |
| SYN-007 | Distinguish eviction of a local cache from removal from the synchronized library. | N for user-facing operations; tombstone protocol exists |
| SYN-008 | Authenticate and store credentials through native secure storage; do not synchronize credentials. | N |
| SYN-009 | Display progress and last successful synchronization, with useful failure recovery. | N |
| SYN-010 | Keep local data on disconnect and allow deliberate reauthorization. | N |
| SYN-011 | Verify bytes and publication rights before any publication upload, import or export. | P: current DRM-free structural checks and SHA-256; end-to-end flow absent |
| SYN-012 | Do not upload existing personal data merely by installing or upgrading the app. | I: no production sync is enabled; consent flow pending |

### 10.2 Logical components

```mermaid
flowchart TD
    UI[Library / Reader] --> LS[Native SQLite library and state]
    LS -->|Same transaction| O[Coalesced transactional outbox]
    O --> P[Persistent journal repository]
    P --> J[Causal operation journal]
    J <--> E[Sync Engine]
    E -->|Before journal CAS| B[Immutable publication preparation]
    E <--> A[Journal provider adapter]
    B <--> BA[Binary object adapter]
    A --> T[Native HTTPS transport]
    BA --> BT[Native binary transport - planned]
    T <--> C[Dropbox or WebDAV]
    BT <--> C
    J --> M[Remote materialization - planned]
    M --> LS
    J --> CR[Conflict review - planned]
    CR --> P
```

The implemented production data path currently ends at local SQLite persistence and outbox staging. The persistent repository, engine, journal HTTPS transport and binary transfer domain contracts exist, but there is no configured production workflow binding these components together. The diagram is therefore an architectural target, not a description of a working cloud feature.

### 10.3 Remote object layout and format

All paths are relative to the user-authorized, existing remote folder. Minima's own objects use flat filenames so provider-specific directory creation is unnecessary. The folder is minima's own storage (owner decision D18, 2026-12-21): only minima writes there, and minima never lists the folder or reads, renames, moves or deletes a file it did not write. After a restart the journal object also carries `epoch` (LIB-019). The user is not expected to place files in it.

| Object | Filename | Payload | Mutability |
| --- | --- | --- | --- |
| Journal | `minima-journal-v2.json` (a v1 journal is read and upgraded, §10.3.1) | UTF-8 JSON, versioned causal operation list | Revision-conditional replacement only |
| Publication | `minima-book-v1-<sha256>.epub` | Exact imported EPUB bytes | Immutable, create-only |
| Cover | `minima-cover-v1-<sha256>` | The book's cover thumbnail, JPEG, PNG or WebP, at most 256 KiB (LIB-016) | Immutable, create-only |

Example logical journal, with illustrative identifiers:

```json
{
  "version": 1,
  "operations": [
    {
      "id": "00000000-0000-4000-8000-000000000001",
      "parents": [],
      "kind": "book",
      "bookId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "value": {"title": "Example", "author": "Author", "filename": "example.epub"}
    },
    {
      "id": "00000000-0000-4000-8000-000000000002",
      "parents": [],
      "kind": "progress",
      "bookId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "deviceId": "00000000-0000-4000-8000-000000000003",
      "value": {"cfi": "epubcfi(/6/2)", "wordsPerMinute": 225, "readAt": "2026-12-12T08:30:00Z"}
    }
  ]
}
```

Whitespace and key ordering in this illustration are for readability. The wire encoder sorts operation IDs, parent IDs and object keys for deterministic canonical encoding. No arbitrary extension fields are accepted in v1. Metadata and notes are plaintext within the user's provider account; TLS protects transport, not data against the storage provider. End-to-end encryption is not part of the current design and must not be implied in privacy claims.

#### 10.3.1 Journal format version 2 (owner decision, 2026-12-18)

The `book` operation value grows from `{title, author, filename}` to:

```json
{
  "title": "…", "subtitle": null, "titleSort": "…",
  "authors": [{"name": "…", "sort": "…"}],
  "published": "1980", "series": null, "seriesIndex": null,
  "publisher": null, "language": "it", "isbn10": null, "isbn13": null,
  "subjects": [], "pages": null,
  "filename": "…"
}
```

- `sources` (2026-12-18, the remote paths of discovered files) is withdrawn with discovery (D18). A journal written by a development build may still hold it: a reader ignores it, and no client writes it (owner decision OD-2, 2026-12-21). The format stays version 2.
- The journal file becomes `minima-journal-v2.json`. A v2 client reads a v1 journal, upgrades it in one conditional write, and keeps the v1 file. A v1 client finds no v2 journal it understands and stays as it is (fail closed). Canonical encoding and bounds rules (§10.3, O-08) are unchanged; per-field bounds: strings ≤ 1,024 bytes, ≤ 32 authors, ≤ 32 subjects.
- The `progress` value gains `fraction`, the position in the book from 0 to 1 with three decimals (LIB-014), and a new `finished` entity records that a book has been read (LIB-015, §10.4).

### 10.4 Causal operation model

Every operation SHALL have a globally unique UUID, a 64-character lowercase SHA-256 book identity, an entity kind, explicit observed parent operation IDs and a typed payload or `null` tombstone. Its ID is not a timestamp or sequence number. Entity keys are:

| Kind | Entity key | Payload |
| --- | --- | --- |
| book | `<bookId>/book` | title, author, filename |
| highlight | `<bookId>/highlight/<highlightId>` | complete Highlight record |
| progress | `<bookId>/progress/<deviceId>` | cfi, wordsPerMinute, readAt, fraction (journal v2) |
| finished | `<bookId>/finished` | finishedAt; a `null` tombstone means not finished (journal v2, LIB-015) |

An operation supersedes exactly its declared parents. An entity's current heads are operations not superseded by any child. Ancestors remain in the journal so replay of old changes cannot resurrect an observed deletion. Independent entities merge without interaction. Concurrent heads on the same entity constitute a conflict, including an edit concurrent with a deletion.

**SYN-013.** Merge SHALL be a deterministic union by operation ID. It SHALL be idempotent, commutative and associative for valid journals within protocol limits. Reusing an operation ID with a different payload is corruption, not a conflict that can be resolved by selecting the newest timestamp.

**SYN-014.** Validate version, types, field sets, IDs, numeric bounds, parent uniqueness, existence of parents, entity-key consistency and acyclicity before accepting a journal. Reject unknown schema versions and invalid graphs without replacing local history. Bound parsing and processing resources before materialization.

**SYN-015.** A new local edit references only the operation(s) actually observed by the reader. A remote version fetched into the journal but not shown/applied to the reader SHALL NOT become an implicit parent of a later local edit. Explicit resolution may reference multiple conflicting heads only after the user deliberately reviews them.

**SYN-016.** Device identity is a persistent randomly generated UUID, not a hardware identifier, account identifier or device name. A reinstall or cleared local database may create a new logical device. Clock timestamps are informative for session ordering and UI, not causal authority. The implementation retains progress per device. The target resume policy is to offer a recent valid session, with explicit confirmation when there is ambiguity, never select the largest CFI merely because it appears farther into a book. The offer is made once per position: a position already answered on this device, at the same place, or read before this device's own last reading is not offered again (owner, 2026-12-25). Automatic selection rules and clock-skew tolerance remain to be approved.

### 10.5 Conflict examples and resolution requirements

| Scenario | Causal result | Target UI/materialization behavior |
| --- | --- | --- |
| Device A and B create different highlights offline | Two independent live entities | Display both once |
| Both edit the same note from common parent X | Two live heads A and B | Preserve both; display a conflict with both alternatives |
| A deletes a highlight while B edits it | Tombstone and live head | Do not erase B's text; request keep/delete/merge decision |
| A deletes after observing B's edit | Single tombstone head | Remove the highlight from the normal view; retain journal history |
| Delayed copy of an old ancestor is received | Already-known or superseded operation | No resurrection, no duplicate |
| Two devices have different reading positions | Separate progress entities | Keep both; offer a valid resume choice |
| Metadata for identical bytes differs | Concurrent book heads | Preserve identity and alternatives; no duplicate EPUB |
| Unknown parent or duplicate ID with different contents | Invalid journal | Reject and report; leave local records untouched |

**SYN-017.** Conflict UI SHALL show the relevant book, passage, competing note text, deletion state and sufficient provenance to allow a deliberate decision. Time/device labels may be helpful but shall not misrepresent causal ordering. Options shall include keeping a chosen version and, for text notes, preserving both or editing a merged version. A resolution creates a new operation with precisely the observed competing heads as parents. A newly arrived concurrent head remains unresolved. The baseline has no conflict review screen or native resolution transaction.

### 10.6 Transactional outbox and persistent repository

Native SQLite triggers enqueue book metadata on insert and state snapshots on insert or changed payload update. They run in the same transaction as the underlying write. A one-time migration seeds pre-existing records. Repeated changes for the same `(kind, book_id)` coalesce to the latest pending snapshot and acquire a new increasing sequence. This is snapshot staging, not a complete audit trail of every keystroke or page turn.

The persistent journal document contains `version`, stable `deviceId`, `journal`, an `observed` entity-key-to-operation-ID mapping and, only after a cleanup of the cloud, `epoch` (LIB-019) and `purged` (LIB-018). The SQLite storage row has an independent revision. Conversion of pending state generates only necessary changes: new or edited highlights, tombstones for previously observed highlights absent from the current snapshot, and local-device progress when CFI or reading speed changes. Identical payloads and identical positions/speeds do not create repeated operations. Remote-only highlights must not be interpreted as locally deleted merely because they are not yet visible.

**SYN-018.** Commit of the updated journal document, local revision increment and acknowledgement of the exact pending sequence SHALL be atomic. A stale acknowledgement shall not remove a newer outbox row. A failed validation or revision comparison leaves pending data available for retry. Normal local reading SHALL NOT depend on successful network transfer.

Current capture bounds: 128 snapshots per default capture call, eight local revision-contention attempts, and a 12 MiB stored journal document limit. Pending payloads are bounded to 8 MiB. The wire journal is limited to 8 MiB and 20,000 operations; an operation may have at most 128 parents. Limits are current safeguards, not long-term library capacity promises. Large or invalid pending snapshots must remain recoverable; no silent truncation.

**SYN-019.** Capture SHALL be scheduled in bounded batches by a future orchestration service; when more work remains, report pending work and schedule another foreground batch. Do not start overlapping sync sessions for the same library. Normal application shutdown and offline periods must preserve the durable pending data. A corrupt or oversized item requires a recoverable diagnostic and explicit remediation; it must not be silently skipped as if captured.

### 10.7 Reconciliation sequence and failure semantics

```mermaid
sequenceDiagram
    participant L as Local SQLite / journal
    participant S as Sync orchestration
    participant R as Remote provider
    S->>L: Capture pending snapshots
    S->>R: Read journal and revision
    R-->>S: Snapshot or absent
    S->>L: Validate and atomically merge remote history
    L-->>S: Merged journal
    S->>R: Create newly referenced EPUB objects (if required)
    Note over S,R: Verify local hash and preflight; verify existing bytes on conflict
    S->>R: CAS journal using revision / create-only
    alt Remote revision changed
        R-->>S: Conflict
        S->>R: Re-read and retry within bound
    else Published or unchanged
        R-->>S: Success
        S->>L: Materialize authorized remote changes (planned)
    end
```

The implemented `SyncEngine` reads a snapshot, decodes/validates it, merges fetched operations into local durable storage, canonicalizes the merged state, and skips publishing if the canonical state is unchanged. For a new empty journal it skips creating an unnecessary remote object. Otherwise it invokes the publication-preparation hook if supplied, then compares and swaps the journal. Remote revision conflicts trigger a fresh read and merge, up to four attempts by default. Local changes and already merged remote changes are retained even if a subsequent request fails. Authentication failures, unexpected statuses, malformed content and transport errors propagate rather than being treated as revision conflicts.

**SYN-020.** Production orchestration SHALL require the publication-preparation hook; the current optional constructor parameter exists to support isolated journal tests and is not sufficient as a production enablement guarantee. A retry may leave an orphan immutable object but must never publish a newly live book reference before its bytes have been prepared. Repeated execution shall be safe.

**SYN-021.** Before declaring a sync successful, distinguish journal convergence, publication availability and reader-state materialization. A merged journal alone is not proof that the reader displays remote notes or that an EPUB can be opened. UI should expose incomplete/pending states rather than a misleading success indicator.

### 10.8 Immutable publication transfer

The file name is derived exclusively from a validated lowercase SHA-256 identifier. No remote metadata-derived path may determine the object location. A book's original filename is metadata, not authority to access a path. Current transfer limit is 50 MiB, consistent with local import. The existing preflight rejects protected and obfuscated files; SHA-256 alone proves byte identity, not EPUB validity or trustworthiness.

**SYN-022.** Before upload, read exact local bytes, verify size and identity, and perform the same structural ZIP/EPUB/DRM preflight as local import. Create the immutable object using provider-specific create-only semantics. If it already exists, read and verify its contents; do not overwrite a corrupt or unexpected object. Failure prevents publication of the new journal reference.

**SYN-023.** Download SHALL validate size, SHA-256 and structural preflight before yielding a record for local materialization. Remote metadata, CFI and notes are untrusted input. Never pass an unverified download through the ordinary local import path merely to make it visible; this would generate echo operations and can corrupt the observed-version mapping.

The transfer currently prepares only newly live book identities relative to the remote journal. Previously referenced remote objects are assumed to obey the protocol until a download verifies them. Repair of missing or externally altered objects, durable upload manifests, resumable transfer, streaming and garbage collection are not implemented. Tombstones never physically delete immutable objects in v1. Future garbage collection requires an explicit retention/acknowledgement protocol and must not delete content still referenced by an offline device.

### 10.9 Remote materialization and selective download (required, not implemented)

**SYN-024.** Introduce a remote application transaction that materializes a validated journal projection into native catalog and reading state, and updates the observed-version mapping atomically. It shall not enqueue ordinary local-edit outbox entries for remote-applied state. A revision or local edit that changes during materialization shall trigger a re-evaluation rather than being overwritten.

**SYN-025.** Preserve all concurrent heads in durable state. An unresolved annotation conflict may have a clearly marked reader projection, but the canonical alternatives remain recoverable. The projection must not cause an accidental deletion when later local state is captured. Book metadata, highlights and progress shall be materializable without requiring the corresponding EPUB bytes immediately, subject to the selected catalog design.

**SYN-026.** Distinguish metadata availability from content availability. A remote-only book can appear in the catalog and be downloaded explicitly. Opening an unavailable book should offer download when online and a clear offline explanation otherwise. Once verified bytes are downloaded, reading works offline. Cache eviction removes only local bytes, not the synchronized book identity, highlights or progress. Amended 2026-12-18: opening is the explicit download (LIB-012). The non-null BLOB issue of the `books` table (O-07) is resolved by the existing "known to the journal, not in the native catalog" state of journalled books.

**SYN-027.** Global library removal is a deliberate user action with an explicit cross-device consequence. It creates a book tombstone, not immediate remote object deletion. LIB-013 defines the user-facing action, its confirmation and the `Removed books` restore list (owner decision, 2026-12-18). The user should be able to distinguish removal, conflict resolution and local cache eviction; retention and restoration rules require product approval. Local book deletion is not yet a user-facing operation in the baseline.

### 10.10 Sync scheduling, status and cancellation

| State | Required behavior |
| --- | --- |
| Disabled | No provider requests; local reading and staging remain available. |
| Authorizing | Explicit user-initiated provider flow; cancellation leaves local library unchanged. |
| Idle | Show configured provider and last successful sync, if any. |
| Pending | Local staged changes or unapplied remote changes remain; distinguish from completed synchronization. |
| Synchronizing | Single-flight session with progress and a safe cancellation mechanism; no blocking reader UI. |
| Offline | Retain queued changes; do not repeatedly prompt for credentials. |
| Needs authorization | Stop provider calls requiring authorization; support reauthorization and disconnect. |
| Conflict | Preserve versions; allow explicit review; unrelated changes can proceed where safe. |
| Error | Present actionable, sanitized reason, retry availability and local-data assurance. |

**SYN-028 (proposed).** Initial production scheduling should be foreground/manual plus a bounded trigger on app resume, after meaningful local changes and when connectivity returns. Background synchronization is optional and subject to mobile OS scheduling restrictions. Never promise immediate background sync. Use capped exponential backoff with jitter for transient failures, respect provider rate-limit information and avoid automatic retries of non-recoverable authentication/schema errors. Scheduling parameters are to be validated on mobile hardware.

## 11. Provider-specific integration

### 11.1 Shared contract

The domain interfaces (`JournalProvider`, `PublicationObjects`, `HttpTransport`, `BinaryTransport`) SHALL remain independent of provider credentials and UI. Provider adapters translate protocol operations into request contracts. Native transport SHALL restrict requests to the configured provider and authorized folder and SHALL NOT expose a general-purpose arbitrary HTTP proxy to publication content or frontend code. TLS certificate verification must remain enabled.

| Operation | Dropbox | WebDAV |
| --- | --- | --- |
| Journal read | POST content API download; extract `rev` | GET; require strong ETag |
| Journal create | Strict `add`, `autorename:false` | PUT `If-None-Match: *` |
| Journal update | `update` with expected revision, strict conflict | PUT `If-Match: <strong ETag>` |
| Concurrent write | Recognized structured HTTP 409 path conflict | HTTP 412 |
| Missing object | Recognized structured path/not_found | HTTP 404 |
| EPUB create | Strict add, no autorename | PUT create-only; expect 201 |
| EPUB download | Content API binary response | GET binary response |
| Authentication target | OAuth 2.0 authorization code + PKCE, scoped app access | HTTPS Basic or Bearer credentials, preferably app-specific |

### 11.2 Dropbox

**DBX-001.** Use a scoped Dropbox app with the least privileges needed for app-folder access; a dedicated folder is preferred. The application owner must register the Dropbox app and configure approved redirect URI(s). No production app key, secret, token or registration is established by this specification. The app is registered with the lowercase name `minima`, so its folder is `Apps/minima` (owner decision, 2026-12-18). Scopes: `files.metadata.read`, `files.content.read`, `files.content.write`.

**DBX-002.** Native authorization SHALL use an external system browser, authorization code with PKCE S256, a cryptographically random verifier and state, verification of the redirect and single-use completion. A public mobile client SHALL NOT embed a client secret. Access tokens SHALL be refreshed when needed using secure refresh-token storage where supported; revocation, expired tokens and canceled consent SHALL be handled explicitly. Never log the callback query or token response.

**DBX-003.** For current v1 object operations, use `https://content.dropboxapi.com/2/files/download` and `/upload` only. Metadata revision is taken from the download `Dropbox-API-Result` header and validated. `Dropbox-API-Arg` contains an ASCII-safe JSON representation of the authorized object path and strict operation mode. `autorename:false` prevents creation of duplicate objects on conflict. Only the exact recognized path/not_found and path/conflict errors map to missing-object and CAS outcomes; unrelated 409 responses are errors.

**DBX-004.** A future production adapter SHALL support the required authorization and connectivity verification, including validating the selected account/folder, scope and provider conditional semantics before enabling sync. Folder listing is not used (D18, 2026-12-21). The Python probe performs upload/download, duplicate and stale-revision tests and cursor continuation against an explicitly selected test folder.

### 11.3 WebDAV

**DAV-001.** Accept an explicitly configured existing HTTPS folder, with no embedded credentials, query or fragment. Resolve the journal and immutable object names within that folder. Support Basic authorization over validated TLS or a provider-compatible Bearer token. Do not fall back to plaintext HTTP or disable certificate checks. Handling private certificate authorities requires an explicit product/security decision, not a blanket insecure toggle.

**DAV-002.** A successful GET of the journal SHALL yield a strong ETag. Weak or missing ETags must fail safely because the current protocol depends on compare-and-swap semantics. PUT with `If-None-Match: *` is used for creation and `If-Match` for update; HTTP 412 signals contention. A provider returning success while ignoring conditional headers is incompatible with the v1 protocol.

**DAV-003.** Prior to enabling production synchronization, verify the server's behavior using an isolated, randomly named test object: round trip, create-only conflict, strong ETag, revision-conditional update and stale-write rejection. Clean up the probe object when possible, and report a remaining path if cleanup fails. Never test destructive semantics against an existing user book. A failed probe shall block synchronization, not silently relax the conditions.

**DAV-004.** Test representative WebDAV servers before compatibility claims, including differing ETag formatting, Unicode/escaped paths, authentication failures, rate limits, redirects, stale revisions and network interruption. No broad claim of compatibility with every WebDAV implementation is approved.

**DAV-005 (withdrawn 2026-12-21, D18).** WebDAV discovery and ranged reads, with the range step of the probe.

### 11.4 Current native HTTP transport and gaps

The Rust journal client uses `reqwest` with rustls TLS (on iOS, the system's own TLS), HTTPS only, redirects disabled, a 10-second connect timeout, a 60-second overall timeout, bounded request/response sizes (8 MiB for journal traffic), bounded headers and method/path/conditional-header validation. It marks authorization headers sensitive and sanitizes transport errors. Response bodies are received with a byte limit. Success bodies must be valid UTF-8; structured errors are interpreted by the adapter. The allowed response header set includes ETag and Dropbox API metadata.

The registered transport command currently receives its scope and authorization from the caller. This is a protocol-validation boundary, not a trusted user-consent boundary. Before production enablement, bind it to a native, user-authorized configuration and resolve credentials inside the trusted native layer. Publication frames must not have access to sync IPC. The binary adapter currently has only an injected contract and tests; no native binary transport has been integrated. A production binary path must enforce equivalent endpoint restrictions, create-only writes, bounded request and streaming response limits, interruption handling and verified content identity. It must not bypass the existing EPUB validation contract.

**Discovery reads (withdrawn 2026-12-21, D18).** The transport reads and writes only minima's own objects by name: the journal and the create-only content-addressed EPUB and cover objects. It never lists the folder.

## 12. Data model and persistence

### 12.1 Domain model

| Type | Fields | Meaning |
| --- | --- | --- |
| `BookMetadata` | `id`, `title`, `author`, `filename`; since 2026-12-18 also `subtitle`, `titleSort`, `authors[]`, `published`, `series`, `seriesIndex`, `publisher`, `language`, `isbn10`, `isbn13`, `subjects[]`, `pages` (LIB-003) | Identity and display metadata; no EPUB bytes. |
| `BookRecord` | `BookMetadata` + `data` | Imported immutable bytes (`ArrayBuffer` or legacy `Blob`). |
| `Highlight` | `id`, `cfi`, `section`, `chapter`, `offset`, `text`, `note`, `createdAt` | Durable annotation and reading-order information. |
| `ReadingState` | `id`, `cfi`, `highlights`, `wordsPerMinute` | Local per-book snapshot; default CFI null, speed 225, empty highlights. |
| `TocItem` | `label`, `href`, optional `subitems` | Logical publication navigation hierarchy. |
| `Location` | `cfi`, optional section, TOC item, visible range, time and deliberate-turn indicator | Runtime renderer event data; DOM Range is not persisted. |
| `Typography` | `font`, `size`, `lineHeight`, `margin`, `align` | Device-local preference values. |
| `Journal` | `version`, `operations` | Versioned causal sync history. |
| `Operation` | typed change + `id`, `parents` | Immutable logical mutation. |
| `PendingSnapshot` | `sequence`, `kind`, `bookId`, `payload`, `capturedAt` | Coalesced local change awaiting journal capture. |
| `StorageSnapshot` | `revision`, `document`, optional pending record | Optimistic local journal transaction input. |

### 12.2 Native SQLite schema at inspected revision

Database location: application-specific data directory resolved by Tauri, filename `minima.sqlite3`. This is not a user-selected path or synchronized file. SQL queries use bound parameters; connections have a busy timeout. SQLite is bundled through rusqlite. The schema currently stores reading state as a JSON snapshot rather than separate normalized annotation rows.

| Table | Columns / keys | Notes |
| --- | --- | --- |
| `books` | `id TEXT PRIMARY KEY NOT NULL`, `title`, `author`, `filename`, `data BLOB NOT NULL` | SHA-256 keyed immutable EPUB bytes. Metadata-only listing query. |
| `reading_states` | `book_id TEXT PRIMARY KEY NOT NULL`, `payload TEXT NOT NULL` | Serialized typed reading state. |
| `sync_document` | `singleton INTEGER PRIMARY KEY CHECK(singleton=1)`, `revision INTEGER NOT NULL`, `document TEXT` | Single persistent journal/observed-map/device document. |
| `sync_outbox` | `sequence INTEGER PRIMARY KEY AUTOINCREMENT`, `kind`, `book_id`, `payload`, `captured_at`, unique `(kind, book_id)` | Transactional staged snapshots; kind book/state. |
| `sync_migrations` | `version INTEGER PRIMARY KEY` | One-time backfill marker for sync migration. |

```mermaid
erDiagram
    BOOKS ||--o| READING_STATES : "logical book identity"
    BOOKS ||--o{ SYNC_OUTBOX : "staged snapshots by book"
    SYNC_DOCUMENT ||--o{ SYNC_OUTBOX : "consumes by sequence"
    BOOKS {
      text id PK
      text title
      text author
      text filename
      blob data
    }
    READING_STATES {
      text book_id PK
      text payload
    }
    SYNC_DOCUMENT {
      integer singleton PK
      integer revision
      text document
    }
    SYNC_OUTBOX {
      integer sequence PK
      text kind
      text book_id
      text payload
      text captured_at
    }
```

Relationships in the diagram are logical, not a claim that SQL foreign-key constraints currently enforce them. Remote-only books, conflict projections and transactionally suppressed remote application require schema evolution. Use explicit versioned migrations for future changes. Migration must preserve data and tolerate application interruption; never use destructive reset as a normal upgrade path.

Schema changes approved on 2026-12-18 (remote library, export and settings), as amended on 2026-12-21:

| Change | Detail |
|---|---|
| `BookMetadata` (amended, owner decision 2026-12-18) | adds the LIB-003 fields; `author` stays as the joined display form for compatibility |
| `books` (amended, migration) | adds nullable columns `subtitle`, `title_sort`, `authors_json`, `published`, `series`, `series_index REAL`, `publisher`, `language`, `isbn10`, `isbn13`, `subjects_json`, `pages INTEGER`; filled from the stored EPUB on migration, in bounded batches |
| `remote_files` (2026-12-18; dropped by schema v10, D18) | `provider`, `path`, `revision`, `size`, `provider_file_id` (Dropbox `id`, nullable), `metadata_json`, `status` (`pending`, `ready`, `unsupported`, `failed`, `no-remote-copy`), `fingerprint` (nullable, set on linking), `seen_at`; primary key (`provider`, `path`, `revision`) (schema v6: a changed revision is a new row; `no-remote-copy` keeps a linked row the provider no longer lists) |
| `discovery_state` (2026-12-18; dropped by schema v10, D18) | per provider: Dropbox cursor, WebDAV collection ETags, last full listing time, `relist_marker`, `last_full_verification_at`, `scope`, `walk_json`, `range_supported` (schema v7) |
| `remote_thumbnails` (schema v7; dropped by schema v10, D18) | `provider`, `path`, `revision`, `mime`, `bytes`; the device-local cover thumbnail of a discovered file, deleted with its `remote_files` row |
| `settings` (new, owner decision 2026-12-18) | UX-017; device-local, no trigger |
| `note_destinations` (new, owner decision 2026-12-18) | `book_id`, `kind` (`note`, `canvas`), relative path; device-local memory for OBS-015 step 1 |

All new tables are device-local caches or preferences: no sync trigger, no outbox capture. Migrations are versioned and non-destructive (§12.2).

### 12.3 Browser preview storage

The browser development preview uses IndexedDB database `minima-poc`, version 1, with `books` and `states` object stores keyed by `id`. It is not a separate supported cloud client. Native code uses SQLite through Tauri IPC. The native app never reads, imports or deletes IndexedDB data: books, highlights or notes that exist only in IndexedDB are no longer shown by the native app, the data is left on disk untouched, and a book known to the sync journal but absent from the native catalog shows as "Not downloaded". A native error propagates rather than silently switching to browser storage. Native storage-origin stability and large-book IPC have yet to be verified.

**DAT-001.** Import operations SHALL be idempotent by publication fingerprint. A second import of identical bytes shall not replace existing native metadata or state. Imported bytes are immutable. Native code verifies SHA-256 and bounds metadata/size; do not trust a caller-provided digest without recomputation.

**DAT-002.** Validate local state before storage; native reading state enforces publication identity, integer reading speed in 60–800 wpm and an 8 MiB serialized payload limit. Persistence SHALL preserve previously committed state on error. Future schema should support explicit migration and validation of CFI and annotation invariants without discarding recoverable data.

**DAT-003.** Normal catalog listing SHALL not retrieve all native BLOBs. Native reads return publication bytes on demand. Current import uses bounded Base64 IPC and native reads use binary IPC; these are not streaming. On mobile, verify peak memory, cancellation and OS termination behavior with large books, and replace transport with bounded streaming or staged files if needed.

**DAT-004.** Device-local preferences, credentials, file permissions and runtime state SHALL remain separate from synchronized reading data. Typography is currently persisted in localStorage. The appearance (Paper, Night, Follow system, E-ink mode) is persisted in localStorage on the device and is never synchronized.

**DAT-005 (proposed).** Provide a documented local backup/recovery mechanism independent of cloud sync. Exporting Markdown is not a complete library backup. Until such a mechanism exists, explain the data consequences of uninstall, clear-data, provider disconnect and deletion. Do not promise recovery of data never backed up or synchronized.

## 13. Application architecture and interfaces

### 13.1 Architectural style

Minima uses a shared web frontend inside Tauri 2 and a native Rust application core. This design allows the same EPUB engine, reading UI, domain rules and test suite to serve iOS, Android and Linux. It does not imply identical OS integrations or that all business logic already resides in Rust. Reading-time calculation, journal reconciliation and Markdown merge are currently TypeScript domain modules. SQLite, native file replacement, outbox persistence and HTTPS transport are implemented in Rust.

```mermaid
flowchart TD
    V[App.svelte / shared presentation] --> R[ReaderEngine adapter]
    R --> F[foliate-js / publication WebView frames]
    V --> D[Domain services: pace, chapters, annotation export, sync]
    D --> S[Repository and transport interfaces]
    S --> B[IndexedDB browser preview]
    S --> I[Tauri typed IPC]
    I --> N[Rust native services]
    N --> Q[(SQLite)]
    N --> H[Native HTTPS]
    N --> O[OS file / permissions / secure credentials]
```

**ARC-001.** Presentation components SHALL depend on explicit application services rather than implement persistence or network protocols. Domain algorithms SHALL be testable without mounting a WebView, launching Tauri or connecting to a provider. The current `App.svelte` contains significant orchestration; extract cohesive services when adding complexity, without gratuitous rewrites of working features.

**ARC-002.** Apply TDD, Clean Code, SOLID and the Single Level of Abstraction Principle (SLAP). A bug fix should first have a regression test where practical. Define contracts before adding adapters, avoid broad interfaces that force unrelated implementations, and keep each method at a consistent conceptual level. Document genuine constraints that prevent test-first development; do not describe tests added after implementation as evidence of strict TDD.

**ARC-003.** Keep publication identity, location, rendering, rights, persistence, synchronization and export separate. The named target boundaries in `docs/architecture.md` are design contracts; not all are currently formal interfaces. Introduce `PublicationProvider`, `PublicationLocator` and `RightsManager` incrementally before protected publication support, without making the existing EPUB engine responsible for DRM licensing or cloud authentication.

### 13.2 Stack and dependency baseline

Versions below describe manifest constraints or the pinned engine revision at the inspected commit, not a fully locked dependency graph. Transitive versions can change between builds until lockfiles are committed.

| Layer | Component | Baseline |
| --- | --- | --- |
| Native runtime | Tauri | 2.x |
| UI | Svelte | 5.x |
| Language / build | TypeScript, Vite | ~5.7.0, ^6.0.0 |
| EPUB engine | foliate-js | `78914aef4466eb960965702401634c2cb348e9b1` |
| ZIP handling | @zip.js/zip.js, fflate | 2.8.22, 0.8.4 |
| Native language | Rust | Edition 2021; stable toolchain in CI |
| SQLite | rusqlite | 0.43, bundled SQLite |
| Native HTTPS | reqwest, rustls | reqwest 0.12 with rustls-tls; native-tls on iOS |
| Data encoding | serde, serde_json, base64, sha2 | 1, 1, 0.22, 0.10 |
| Desktop files | tauri-plugin-dialog, tempfile | 2, 3; desktop-only |
| Frontend tests | Vitest, Playwright | 5.1.2, ^1.51.0 |
| Development runtime | Node.js | 22 in CI and container |

The pinned Foliate checkout is prepared by `scripts/prepare-foliate.mjs` during npm installation. Its upstream MIT license remains applicable; Minima's original code is MPL-2.0. The preparation step substitutes the configured ZIP dependencies and intentionally disables PDF support. Retain the upstream license and audit the pinned engine and its changes separately from npm's dependency audit. Do not copy code from differently licensed reader applications without compatibility review.

### 13.3 Source organization and responsibility map

| Path | Responsibility |
| --- | --- |
| `src/App.svelte`, `src/style.css` | Library and reader presentation; transient panels and orchestration. |
| `src/lib/engine.ts`, `src/foliate.d.ts` | Foliate adapter, navigation, CFI, selection, annotation drawing and content isolation. |
| `src/lib/epub-validation.ts` | Bounded ZIP structure and protected-publication preflight. |
| `src/lib/chapter-time.ts`, `chapter-index.ts` | Readable text counting, semantic chapter bounds and remaining words. |
| `src/lib/reading-fonts.ts`, `tap-zones.ts`, `page-extras.ts` | Bundled reading fonts as blob URLs for the publication frame; tap zone presets; page extras preferences. |
| `src/lib/last-read.ts`, `src/BookCover.svelte` | The device-local last-read book for Continue reading; a book cover or its typographic stand-in. |
| `src/lib/book-map.ts`, `src/BookMap.svelte` | Book map rows, summary and e-ink pages; the full-screen map component. |
| `src/lib/status-line.ts` | Status line text in time or pages mode, and its device-local mode preference. |
| `src/lib/reading-time.ts`, `reading-pace.ts` | Time conversion and adaptive estimate. |
| `src/lib/typography.ts` | Normalized device preferences and constrained CSS. |
| `src/lib/model.ts` | Shared local data contracts. |
| `src/lib/storage.ts`, `library-repository.ts`, `state-repository.ts` | Browser storage, native or preview store composition. |
| `src/lib/native-library.ts`, `native-state.ts` | Tauri IPC adapters. |
| `src/lib/export.ts`, `new-note.ts`, `obsidian-note.ts`, `obsidian-export.ts`, `vault-export.ts` | Markdown rendering, new notes from templates, managed note merge, export surfaces, vault export. |
| `src/lib/map-tree.ts`, `map-layout.ts`, `map-canvas.ts`, `map-export.ts` | The book map as a canvas: cards, radial layout, JSON Canvas merge, vault export. |
| `src/lib/sync/journal.ts`, `engine.ts` | Protocol validation, causal merge, heads and conditional reconciliation. |
| `src/lib/sync/persistent.ts`, `native-repository.ts` | Persistent journal and outbox capture. |
| `src/lib/sync/http.ts`, `native-http.ts`, `dropbox.ts`, `webdav.ts` | Journal transport abstraction and provider adapters. |
| `src/lib/sync/publications.ts`, `publication-providers.ts` | Immutable EPUB verification/transfer and binary adapter contracts. |
| `src-tauri/src/library_store.rs`, `reading_store.rs` | Native durable library and per-book reading state. |
| `src-tauri/src/sync_store.rs`, `sync_schema.sql` | Local sync snapshot revision and transactional outbox. |
| `src-tauri/src/sync_http.rs` | Scoped native journal HTTPS requests. |
| `src-tauri/src/obsidian_file.rs` | User-selected native desktop note updates. |
| `src-tauri/src/vault.rs`, `vault_files.rs`, `book_details.rs` | Vault grant, bounded note search, no-replace note and cover creation; metadata of one book. |
| `src-tauri/src/lib.rs`, `tauri.conf.json` | Native initialization, command registration and runtime configuration. |
| `e2e/reader.spec.ts`, `*.test.ts`, Rust test modules | Automated acceptance and domain/storage tests. |
| `container/`, `CONTAINER.md`, `AGENTS.md` | Development environment and coding-agent constraints. |

### 13.4 Native IPC contract

The frontend SHALL invoke only narrowly defined native commands. Use typed arguments, bound sizes, validated identifiers and sanitized errors. The following table describes a subset of the registered commands, not proposed arbitrary filesystem or network access. The complete list of 67 commands is `COMMANDS` in `src-tauri/build.rs`; each is granted to window `main` only through `src-tauri/capabilities/default.json`.

| Command | Logical input | Output / effect |
| --- | --- | --- |
| `list_library` | none | Array of book metadata, without BLOBs. |
| `read_publication` | book fingerprint | Binary EPUB bytes; missing/invalid identity is an error. |
| `import_local_publication` | metadata, Base64 bytes | `imported`, `duplicate` or a code-only refusal after size, hash and EPUB preflight validation. |
| `read_reading_state_v2` | book fingerprint | Typed state or null. |
| `write_leased_reading_state` | reader lease, typed state | Guarded upsert of a validated reading snapshot; transactionally stages the change. |
| `supports_obsidian_file_export` | none | Desktop capability boolean. |
| `choose_obsidian_note` | proposed filename | Cancel or one-use token, existing content and selected filename. |
| `write_obsidian_note` | token, merged content | Guarded native write; no arbitrary path argument. |
| `share_note` | sanitized stem, content | Opens the mobile share sheet with the note as text and as a `.md` file; `unavailable` on desktop. |
| `read_vault`, `choose_vault_folder`, `choose_vault_subfolder` | none | Vault display name and state, never its path; a folder relative to the vault. |
| `list_vault_folders` | a folder relative to the vault | The names of the folders directly inside it, at most 1000, without hidden ones; none when it does not exist. |
| `find_vault_note` | `note` or `canvas`, book fingerprint | Missing, ambiguous, or a one-use token with content and filename. |
| `create_vault_note`, `create_vault_quote`, `write_vault_cover` | sanitized stem, content or Base64 image | New file in the configured folder, never a replacement. |
| `read_book_details` | book fingerprint | Catalog metadata of one book. |
| `take_highlight_link` | none | The link to a highlight the application was last opened with, once: a book fingerprint and a highlight UUID, or null. |
| `open_feedback_email` | subject and note, at most 500 bytes each | Opens an email to minima in the email app, with the version, the system and the device; `unavailable` when it is known that nothing opens it. |
| `open_support_page` | none | Opens the Ko-fi page of minima in the browser; `unavailable` when it is known that nothing opens it. |
| `set_status_bar_hidden` | boolean | Hides or shows the iOS status bar; no effect on Linux and Android. |
| `read_sync_snapshot` | include pending flag | Local revision, serialized document, optional oldest pending snapshot. |
| `commit_sync_snapshot` | expected revision, document, optional sequence | Boolean CAS result; exact pending acknowledgement in same transaction. |
| `sync_http_request` | provider scope and request | Bounded response status, selected headers and UTF-8 body. |

**ARC-004.** Reject calls not authorized for the current trusted app context. No raw SQL, unrestricted path writes, shell execution or unrestricted network proxy shall be exposed to publication frames. The existing transport scope is caller-supplied; future production commands SHALL resolve provider scope and credentials from trusted native configuration. Review Tauri capabilities and origin/frame restrictions as release blockers.

**ARC-005.** Treat async completion as potentially stale. A book-open, estimate, export, sync or materialization result from a previous context must not alter a newly selected book. Serialize conflicting writes, cancel or disregard superseded work, and release renderer resources, subscriptions and object URLs when closing a publication. Native commands that can block on files, network or SQLite shall not freeze the UI thread.

## 14. Mobile platform integration

The two mobile targets are the primary products. The current repository includes shared Tauri-compatible code and a mobile entry-point attribute, but no initialized Android or iOS projects, mobile CI or signed application builds. The save dialog is desktop only; mobile writes into the vault the user granted and otherwise opens the share sheet. A successful browser test is useful evidence of web behavior, not of native OS integration.

### 14.1 iOS requirements

| ID | Integration | Acceptance criterion |
| --- | --- | --- |
| IOS-001 | Initialize Tauri iOS project with Xcode/macOS and Rust Apple targets. | Build and install on simulator and physical device; document supported OS versions and architectures. |
| IOS-002 | Import via system document picker / share-to-app where supported. | Read a user-selected EPUB from Files or an authorized provider, validate/copy into sandbox, release temporary access; cancellation leaves no partial book. |
| IOS-003 | Document export and vault access. | Share or save UTF-8 Markdown; update an authorized document safely where available, or offer updated-copy fallback. Handle revoked security-scoped access. |
| IOS-004 | Native secure credential storage. | Store OAuth refresh tokens or WebDAV credentials in Keychain through an audited bridge; deletion/disconnect removes selected secrets. No plaintext credentials in JS storage or logs. |
| IOS-005 | OAuth callback integration. | System browser authorization and verified redirect; reject invalid state, replay and unexpected callback; support cancel/reauthorize. |
| IOS-006 | WKWebView publication isolation and interaction. | Paginate, select and highlight on physical iPhone/iPad; external resources/scripts and native command access blocked as intended. |
| IOS-007 | Lifecycle and memory pressure. | Resume after backgrounding, rotation and OS termination with durable reading state; safely interrupt transfer; handle memory warnings. |
| IOS-008 | Release delivery. | Signed test build, TestFlight validation, privacy disclosure and App Store submission readiness under then-applicable rules. |

Use Swift only for necessary native integration, not as a second implementation of the reader. The specific Apple APIs, entitlement choices, deployment target and signing configuration must be checked against the selected toolchain at implementation time. The user must approve accounts, signing credentials and license acceptance.

### 14.2 Android requirements

| ID | Integration | Acceptance criterion |
| --- | --- | --- |
| AND-001 | Initialize Tauri Android project with Android SDK/NDK, JDK/Gradle and Rust targets. | Build and install debug APK on emulator and physical device; produce signed release candidate AAB. |
| AND-002 | Import via Storage Access Framework or supported share intent. | Handle selected content URI, including cloud document providers; copy/validate within app sandbox, no unrestricted file permission. |
| AND-003 | Document export and vault access. | Create/share Markdown via appropriate system APIs; persist URI permissions only when explicitly granted and needed; safe fallback after revocation. |
| AND-004 | Credential storage. | Use Android Keystore-backed secure storage or equivalent vetted mechanism; no plaintext tokens in browser storage, logs or sync documents. |
| AND-005 | OAuth callback integration. | External browser and verified app callback; validate PKCE/state, cancellation and repeated/invalid callback. |
| AND-006 | Chromium WebView rendering. | Physical device selection, swipe/tap navigation, highlighting, CFI restore and security isolation across supported WebView versions. |
| AND-007 | OS back, lifecycle and resource limits. | Back dismisses appropriate transient controls before leaving book; resume after process death; handle rotation, low memory and network interruption. |
| AND-008 | Release delivery. | Signed AAB, internal testing and Play submission readiness under applicable target SDK and privacy requirements. |

Use Kotlin for the smallest necessary native bridge. Do not introduce Jetpack Compose as a duplicate shared UI. The Android development toolchain may run on Linux, but the currently published Minima development container does not install it. Extend or separate the mobile build environment deliberately; do not modify an environment ad hoc and call it reproducible.

### 14.3 Linux secondary platform

Linux SHALL maintain the shared reading, local storage, export and sync feature set where supported. Existing keyboard and mouse controls and native save dialog are useful desktop adaptations. Native runtime smoke tests must verify real WebKitGTK behavior, IPC, filesystem permissions, vault updates, secure secret storage and display handling. Packaging is currently disabled (`bundle.active: false`). Package format(s), supported distributions, architectures and update channel remain open. Linux release readiness should be measured separately from mobile release readiness, not used to defer mobile integration.

### 14.4 Cross-platform behavior matrix

| Capability | iOS target | Android target | Linux target | Current evidence |
| --- | --- | --- | --- | --- |
| EPUB reading | WKWebView | Android WebView | WebKitGTK | Chromium/WebKit browser E2E; Linux Rust library tests |
| Local library/state | SQLite | SQLite | SQLite | Rust storage tests; no physical mobile runtime |
| Text selection | Touch handles | Touch handles | Pointer/keyboard | Browser selection flow |
| File import | Document picker | SAF/content URI | File picker | HTML file input/browser import |
| Markdown export | Save/share | Create/share | Native file dialog | Browser E2E and Rust desktop file tests |
| Secure credentials | Keychain | Keystore-backed | Secret Service or equivalent | Not implemented |
| Cloud sync | Foreground/resume initially | Foreground/resume initially | Foreground/manual | Domain and simulated provider tests; no live sync |
| Native packaging | Signed iOS application | Signed APK/AAB | Chosen package | Not initialized/enabled |

## 15. Security, privacy and publication rights

### 15.1 Threat model and trust boundaries

Treat every EPUB, remote journal, remote object, metadata field, CFI, Markdown note and provider response as potentially hostile. Trust the installed application code and native services only to the extent established by code review and platform controls. The storage provider is not trusted to maintain causal semantics or file integrity without verification. TLS protects transport; it cannot prevent modification by a compromised provider account. A valid hash proves equality with the claimed identity, not that the EPUB is safe or authorized for distribution.

| Threat | Required protection | Remaining evidence/gap |
| --- | --- | --- |
| Active EPUB script or injected event handler | Sanitize markup, block script loads, restrictive per-document/application CSP; isolate native privileges. | Browser regression tests; full native audit pending. |
| Remote resource tracking or data exfiltration | No unsolicited network requests from publication frames; block external embeds and links unless explicitly authorized. | Tests check script/handler removal and tracking request blocking; broader corpus needed. |
| ZIP bomb, traversal, encrypted archive | Archive/entry/count bounds, path checks, fail-closed protection detection. | Unit tests and structural preflight; decompression resource behavior needs stress tests. |
| Native IPC privilege escalation | Narrow validated commands, capability/origin restrictions, trusted configuration. | Command contracts exist; cross-platform attack tests required. |
| Credential exposure | OS secure storage, native resolution, redaction, no repository/telemetry/sync secrets. | No production auth; transport accepts caller credentials. |
| Remote overwrite and stale writes | Strong revisions, conditional creation and CAS, provider probe. | Simulated tests; actual servers not verified. |
| Corrupt download | SHA-256 and structural preflight before materialization. | Domain tests; native binary path absent. |
| Malformed causal history | Version/schema validation, graph checks, size bounds. | Unit tests; fuzz and resource testing pending. |
| Destructive export | Managed region checksum, path selection, guarded replacement. | Domain/browser/Rust tests; filesystem race remains. |
| Data leakage through logs | Sanitized errors; prohibit secrets, book contents and user notes in diagnostic output. | Review and automated redaction tests needed before release. |

### 15.2 Publication isolation

**SEC-001.** Disable embedded publication script execution, active markup, inline event handlers and unsafe URL schemes. Do not rely solely on a closed Shadow DOM, iframe or CSP as proof of privilege separation. Inspect the upstream Foliate rendering/sandbox behavior and use defense in depth.

**SEC-002.** The app's current Tauri CSP restricts scripts to self, allows specified blob/data publication resources and restricts frames and connections. The reader injects a more restrictive policy into HTML/XHTML publications, removes active markup and intercepts upstream script loading and external link events. Preserve the minimum resource permissions necessary to render legitimate local books. Test CSS imports, SVG, nested documents, unusual URLs and malformed markup, including native WebView behavior. Current guidance is to use trusted EPUBs until this assessment is complete.

**SEC-003.** Separate publication documents from privileged IPC. An untrusted document must not be able to read other books, write files, execute commands, read tokens or trigger sync. Test actual origin and frame behavior on both primary platforms. A successful script-removal fixture alone does not establish this property.

**SEC-004.** Bound input before allocation and during decoding where possible. Maintain file, entry, expanded ZIP, journal, state and note limits. Handle parsing, decompression and malformed Unicode errors without application termination. Fuzz parsers and validate limits against real mobile memory conditions.

### 15.3 Privacy and authorization

**SEC-005.** No Minima account, telemetry, advertising, tracking pixel or mandatory proprietary backend is required. Any future diagnostic sharing must be opt-in, minimize data and be previewable or clearly described. Do not transmit book contents, notes, identifiers or reading history for analytics.

**SEC-006.** Sync is the deliberate exception to local-only data: the selected provider receives authorized publication bytes, metadata, highlights, personal notes and progress. Inform the user before enabling it. Explain provider retention, shared-folder implications and that v1 payloads are not end-to-end encrypted. Do not synchronize typography, platform file grants, secure-storage entries or tokens.

**SEC-007.** Separate credentials by provider/account configuration. Never include secret values in journal JSON, exports, source files, images, CI logs or crash reports. Reauthorization must not discard local data. Provider switch must not automatically upload a library to a different account/folder; require explicit destination approval and define whether history is migrated, retained or reset.

**SEC-008.** Use least-privilege native file access, short-lived selection tokens and explicit user gestures for file export. Reject unsafe paths and do not overwrite unknown documents. The desktop note update mechanism reduces, but does not eliminate, an external-writer race. Document that limitation accurately.

### 15.4 DRM and future rights abstraction

MVP accepts DRM-free EPUB. The current preflight conservatively rejects encrypted entries and archive paths matching protection-related files, including font-obfuscation `encryption.xml`. This means some legitimate DRM-free publications with obfuscated fonts are currently refused. Do not bypass these checks to improve compatibility without explicitly distinguishing obfuscation from rights restrictions and testing the change. The reserved ZIP "enhanced deflating" flag (general purpose bit 4), which some publisher tools set on every entry, does not change how an entry is read and is accepted.

**DRM-001.** Future publication providers shall expose reading, copy, highlight, export and sync permissions through a rights-aware contract. A denied or unknown right fails closed. No decrypted protected EPUB, DRM key, license token or activation secret shall be stored in a cloud object or exported as if it were unrestricted content.

**DRM-002.** Readium LCP is a post-MVP feasibility milestone. Assess approved libraries, platform coverage, licensing/certification, protected storage, license acquisition/renewal, passphrase handling and permitted annotation export. Do not promise LCP support until the required agreements and technical integration are established.

**DRM-003.** Adobe DRM is a separate post-MVP feasibility milestone. Assess vendor SDK availability, commercial terms, supported platforms, activation/device limits, distribution and MPL-2.0 compatibility. Keep proprietary components separately identifiable and avoid importing their code into MPL-covered files without license review. No vendor commitment or SDK integration exists in the inspected repository.

### 15.5 Remote library and export surfaces (owner decision, 2026-12-18)

- minima reads only objects it wrote, by name (D18). A downloaded cover object is untrusted input: bounded and decoded as LIB-016 says. No remote value can name a local path.
- Templates are user content. Rendering cannot produce a path outside the vault: file names are sanitized after rendering, and folders are validated relative paths.
- The vault grant is the narrowest grant the platform offers. No broad storage permission is requested (OBS-008 unchanged).
- Nothing leaves the device except requests to the chosen provider. No telemetry.

## 16. Non-functional requirements

Numerical values in this section are proposed initial engineering targets, not measured baseline performance or approved service guarantees. Establish a reproducible device corpus and measurement method before adopting them as release thresholds.

| ID | Quality attribute | Proposed acceptance target / measurement |
| --- | --- | --- |
| NFR-001 | Responsiveness | Ordinary page turn visibly completes within 250 ms at p95 after layout is ready on reference mobile devices; record cold section transitions separately. |
| NFR-002 | Startup/resume | Local library interactive within 2 s p95 and cached typical EPUB readable within 3 s p95 on reference devices; distinguish cold/warm runs. |
| NFR-003 | Memory | No crash or OS kill when importing and reading supported 50 MiB EPUBs; profile peak memory across IPC, archive parsing, reflow and sync. Set a device-specific budget from measured results. |
| NFR-004 | Storage | Catalog queries do not load EPUB BLOBs; avoid duplicate stored bytes for identical fingerprints. Measure migration disk expansion and journal growth. |
| NFR-005 | Battery | No continuous foreground polling or unbounded background tasks; measure representative 30-minute offline and synchronized reading sessions. Set a battery budget after baseline measurement. |
| NFR-006 | Accessibility | Test VoiceOver, TalkBack and Linux keyboard navigation; accessible names, contrast, scalable text, focus restoration and touch target sizing. |
| NFR-007 | Reliability | No lost committed annotations after restart, interrupted export, failed network transfer or revision conflict in fault-injection tests. |
| NFR-008 | Compatibility | Representative EPUB 2/3 corpus, nested TOC, images, fonts, RTL, fragmented XHTML and malformed/protected archives; document exceptions. |
| NFR-009 | Scalability | Test at least 1,000 catalog entries and a heavily annotated book with bounded memory. Journal operation/byte limits remain explicit; implement compaction before promising large synchronized libraries. |
| NFR-010 | Maintainability | Shared domain code, explicit interfaces, regression tests, no duplicated mobile business logic; review complexity and dependency boundaries. |
| NFR-011 | Reproducibility | Commit npm/Cargo lockfiles, use locked installs in CI, pin engine and relevant actions, record toolchain and image revisions. Current baseline lacks lockfiles. |
| NFR-012 | Observability | Useful local error categories and optional redacted diagnostic reports; never leak content or credentials. |
| NFR-013 | Internationalization | Unicode metadata, text and filenames; RTL and multilingual word counting validation. UI in English and Italian, following the device language (`docs/canon/ui-design-bible.md` §10). |
| NFR-014 | Resilience | OS termination, disk full, storage revocation, expired tokens and intermittent connectivity do not corrupt previously committed data. |

## 17. Error handling and recovery

Errors SHALL be actionable and non-destructive. Preserve the last known committed state. Display concise messages, with detailed sanitized diagnostics available separately. Do not conflate local persistence failure with provider synchronization failure. Only transient failures are automatically retried; user intervention is required for authorization, unsupported content, unsafe files and unresolved conflicts.

| Error class | Required response | Retry policy |
| --- | --- | --- |
| User cancels picker or authorization | Return to prior view; no false success or unnecessary error. | User action only |
| Unsupported, protected or invalid EPUB | Refuse import/open with reason; preserve existing library. | After choosing a supported book |
| Duplicate publication | Reuse existing fingerprint and state; avoid duplicate catalog entry. | Idempotent |
| Local database failure / disk full | Report local save failure; retain prior committed data, avoid silent browser fallback. | Explicit retry after remediation |
| Invalid/stale CFI | Attempt documented safe fallback to valid location; do not silently overwrite last recoverable position. | After resolving location; target improvement |
| Estimate unavailable | Show concise unavailable state; reading remains functional. | Recompute on next valid location |
| Obsidian marker/checksum conflict | Refuse overwrite; guide user to move manual changes or export new copy. | Explicit after review |
| Invalid UTF-8 / oversized note | Refuse safe update without truncation. | After choosing valid note |
| Expired export token / changed file | Require a fresh selection and merge. | Explicit retry |
| Offline / transport timeout | Retain outbox and journal; show pending/offline. | Bounded backoff when enabled |
| Authentication rejected | Stop affected sync; reauthorize or disconnect. | Not until authorization repaired |
| Remote revision conflict | Re-read and merge; preserve concurrent heads. | Four attempts in current engine |
| Remote invalid journal | Reject without replacing local journal; report schema or corruption. | Explicit remediation |
| Remote object missing or corrupt | Refuse unverified import; preserve metadata/history; report unavailable. | Explicit repair/retry; no blind overwrite |
| Local journal limit reached | Preserve staged changes; explain capacity/maintenance requirement. | After recovery/compaction; no silent truncation |

**ERR-001.** Track asynchronous errors at the operation boundary and prevent a failed task from leaving controls permanently disabled. Do not claim completion merely because a download or save was requested. Cancellation is a distinct outcome. Native and mobile lifecycle events must not lose state already reported as durably saved.

**ERR-002.** Use atomic transactions for related state changes and conditional operations for concurrent resources. Validate before mutating. Avoid an automatic retry that changes the user's intended destination or silently overwrites newer data.

## 18. Testing, quality and development environment

### 18.1 Test strategy

| Test level | Existing evidence | Required extensions |
| --- | --- | --- |
| TypeScript unit | Reading time, pace, chapter boundaries, typography, EPUB preflight, library/state service, Obsidian merge, causal graph/engine, provider contracts, persistence and immutable objects. | Regression tests for every new rule; property tests/fuzzing of journals, parsing and export; orchestration/materialization tests. |
| Rust library tests | SQLite state/catalog round trips, migration, file safety, outbox transactions and native journal HTTP validation. | Schema evolution, concurrent materialization, cancellation, native binary transport, secure credential/config boundaries. |
| Browser E2E | Chromium and WebKit import/read/highlight/export/resume, managed note update/conflict and semantic chapter/typography flow. | More EPUB fixtures, orientation/viewport/RTL, accessibility, malicious content and failure paths. |
| Native runtime | Linux library compilation/tests only; not a full native UI smoke test. | Launch installed application, exercise IPC, real native save dialog, migration and secure storage. |
| Mobile | No initialized project or device evidence. | Native build/simulator/emulator, physical-device UX/security/lifecycle/permissions tests, signed release candidate. |
| Provider integration | Mocked request/response tests and opt-in Python probe script. | Real dedicated Dropbox/WebDAV test accounts, probe, two-device sync, interrupted transfers and auth refresh/revocation. |
| Performance | No established device benchmark evidence. | Reproducible reference corpus and measurement plan for NFR targets. |
| Security | npm audit and targeted isolation regressions. | Rust dependency and upstream engine audit, native IPC threat tests, fuzzing, secrets review and privacy assessment. |

### 18.2 Critical acceptance scenarios

| Scenario | Preconditions and steps | Pass condition |
| --- | --- | --- |
| AC-01: first offline reading | Fresh installed app, network disabled, select valid EPUB, read and close. | Book and valid position retained after restart without account/login. |
| AC-02: duplicate import | Import identical bytes under two filenames. | One identity; existing highlights and position unchanged. |
| AC-03: adaptive pace | Read a chapter with deliberate valid forward turns, pause, jump and reverse. | Only valid samples affect saved estimate; correct remaining time. |
| AC-04: reflow | Highlight a passage; change font, size, spacing and rotate. | Same passage remains anchored; location restore and selection work. |
| AC-05: mobile lifecycle | Read, edit note, background, terminate, relaunch. | Previously committed data retained; no stale UI or leaked document grant. |
| AC-06: Obsidian manual content | Export; add frontmatter and manual note outside managed block; add new highlight; update. | Manual content retained; no duplicate quote. |
| AC-07: Obsidian conflict | Edit inside managed section and request update. | Refuse overwrite, original unchanged. |
| AC-08: mobile native export | Save/share note, cancel and retry; test revoked location permission. | Reliable file or updated-copy fallback; no false success. |
| AC-09: two-device independent edits | Configure same authorized provider; disconnect both; create distinct highlights; reconnect. | Both devices converge and retain both highlights exactly once. |
| AC-10: concurrent edit/delete | Two devices edit/delete same original note independently. | Both heads preserved; explicit resolution converges without losing unseen edit. |
| AC-11: interrupted upload | Stop network during EPUB transfer or journal CAS; restart app and retry. | No newly published dangling reference; local data retained; safe retry. |
| AC-12: selective download | Device B receives metadata; remains offline; later downloads. | Catalog shows availability; verified book opens offline; local eviction retains annotations. |
| AC-13: auth lifecycle | Authorize, expire/revoke token, reauthorize and disconnect. | No secret leakage or automatic data removal; offline reading unaffected. |
| AC-14: malicious EPUB | Import fixtures with scripts, event handlers, remote URLs, unsafe archive and protection markers. | Invalid inputs refused; legitimate inert content has no privileged or unsolicited network access. |
| AC-15: corrupt remote | Return malformed journal or mismatched EPUB hash. | No destructive materialization; clear recoverable status. |
| AC-16: migration and contention | Upgrade an existing native SQLite library across a content schema version; simulate disk failure and concurrent state change. | Existing canonical state retained; no stale acknowledgement deletes newer local edits. |
| AC-17 (withdrawn 2026-12-21, D18): A Calibre-style tree (`Author/Title (id)/book.epub`, three levels, 30 books, 2 protected) is dropped into the remote folder | After one cycle: 28 books appear as not on this device with title, author and cover, 2 as `Unsupported`; transfer ≤ 8 MiB per book with a range-capable fake server; no file in the folder is written |
| AC-18 (withdrawn 2026-12-21, D18): Range ignored by the server | Metadata still appears through the transient full download; bytes are not kept |
| AC-19: Open a not-on-device book | Download with progress, verification, open; offline shows the explanation and changes nothing |
| AC-20 (amended 2026-12-21): The same EPUB is imported on device A and on device B | After both synchronize, one book with the highlights of both |
| AC-21: Grouping × sorting matrix on a fixture library with missing dates, several authors, accents and digits | Groups and orders match §5.4.2 exactly |
| AC-22: Series with 1, 2 and 3 books, missing and equal indexes, a series spanning two authors | Folders only for ≥ 2, order per LIB-011, folder placed per its lowest position |
| AC-23: Note export with a custom template, twice, then the template changed | First: new note at the templated name; second: `unchanged`; after the change: existing note updated in place, not renamed |
| AC-24: Note moved to a subfolder of the notes folder in Obsidian | Found by `minima_id` and updated; two notes with the same id → `refused` |
| AC-25: Canvas export, user moves two cards, edits one, adds a card and an edge; then one highlight is added and two deleted (one of them the edited card) | Moved cards keep positions; edited card kept; user card and edge kept; new card added; the unedited deleted card removed |
| AC-26: First canvas export of a book with 40 highlights in 12 nested chapters | Valid JSON Canvas 1.0; no overlapping Minima nodes; deterministic bytes |
| AC-27: Quote export on Linux with a vault, without a vault, and on mobile | File in quotes folder / save dialog / share sheet with text and `.md`; cancel shows nothing |
| AC-28: Invalid template (unknown placeholder, no `{{highlights}}`, two `{{highlights}}`) | Cannot be saved; inline error names the problem; the previous template stays in effect |
| AC-29: Vault grant revoked (Android SAF, iOS bookmark stale) | `denied`; Settings asks to choose the vault again; nothing written elsewhere |
| AC-30: Remove downloaded copy of a synchronized book (LIB-013) | Local file gone, card shows `Not on this device`, highlights and progress intact, no tombstone published; opening downloads it again |
| AC-31: Clear highlights and notes, confirmed on device A (LIB-013) | Confirmation states the counts; after sync, device B shows none; reading progress unchanged on both; Cancel changes nothing |
| AC-32 (amended 2026-12-21): Remove from library on A, then Restore (LIB-013) | After confirmation the book disappears on A and, after sync, on B; its EPUB and cover objects are still in the folder; `Removed books` lists it; `Restore` makes it live again on both after their next synchronization |
| AC-33: Read 40% of a book on device A, synchronize, look at the library on device B where the book is not downloaded (LIB-014) | B shows the bar at 40% under the cover with the cloud signifier; no number is displayed; the accessible name says `40% read` |
| AC-34: Turn past the last page on A; `Mark as unfinished` on B; `Mark as finished` on a never-opened book (LIB-015) | Check mark replaces the bar and synchronizes each way; the reading position never moves; no confirmation is shown |
| AC-35: Export a note for a book with three authors and two subjects using the default template (OBS-010) | Frontmatter holds `authors` and `genres` as YAML block sequences of quoted strings that Obsidian shows as list properties; `year`, `pages` and `number` are numbers; a missing value leaves the key empty and the YAML valid |
| AC-37: Import a book with a cover on A and synchronize; on B, which does not hold it, synchronize (LIB-016) | B shows the real cover on the cloud card before any download; an invalid cover object leaves the typographic cover; a missing one is asked again only after one day |
| AC-36: Same book with `authors: {{authors|link}}` and `series: "{{series|link}}"`; an author name containing `[` and `|` (OBS-010) | Each author is `"[[Name]]"`; the forbidden characters are removed inside the link; a book without a series renders `series: ""`, never `[[]]` |

Unit tests come first (TDD) for: path validation, OPF metadata extraction (EPUB 2, EPUB 3, Calibre), cover object validation, grouping and sorting, series folding, template parsing and rendering, note lookup, the radial layout, canvas merge, and journal v1 → v2. The pure modules live outside `App.svelte` (NFR-10, AGENTS.md modularity).

AC-01 through AC-37, except the withdrawn AC-17 and AC-18, are release acceptance scenarios, not a claim that the current tests cover every step. Each primary platform must have recorded evidence for applicable scenarios. Run sync cases independently for Dropbox and WebDAV; do not treat one provider as evidence for the other.

### 18.3 CI and build workflow

At the inspected commit, application CI runs on Ubuntu 24.04 with Node.js 22 and stable Rust. It performs npm install, blocking npm audit, Svelte/TypeScript check, Vitest, frontend build, Chromium/WebKit Playwright tests and a separate Linux native Rust library test job. Playwright failure artifacts are retained when generated. Both jobs succeeded in run 48735499387. That result does not establish mobile packaging or live cloud functionality.

Developer commands (Linux):

```sh
npm install
npm run check
npm test
npm run build
npx playwright install --with-deps chromium webkit
npm run test:e2e
cargo test --manifest-path src-tauri/Cargo.toml --lib
npm run dev
npm run tauri -- dev
```

The Playwright dependency installation command is appropriate on a host with required privileges; inside the prepared development image use the bootstrap workflow and do not attempt runtime privileged installation. Do not automatically accept platform SDK licenses on the user's behalf. Commit lockfiles and move toward `npm ci` and locked Cargo operations before release.

### 18.4 Development container

The repository publishes `ghcr.io/paolo-santucci/minima` for Linux/amd64. The Ubuntu 24.04 development image includes Node.js 22, stable Rust with rustfmt/Clippy, Tauri Linux prerequisites, Playwright system libraries, headless display support and common developer tools. Shared scripts and packages are sourced from the `container/common` submodule (`paolo-santucci/common-container`). Bootstrap sets up per-user caches, dependencies, Foliate and matching Playwright browser binaries. The image is for development/testing, not a distributed Minima mobile application.

```sh
git submodule update --init
podman run -it --rm --userns=keep-id:uid=1000,gid=1000 \
    -v "$PWD":/workspace:Z -v minima-home:/home/dev \
    ghcr.io/paolo-santucci/minima:latest
minima-bootstrap
minima-smoke-test --project
minima-smoke-test --full
```

The rootless configuration preserves SELinux and uses non-root user `dev` (UID/GID 1000). Do not obtain root or add system packages at runtime. Modify the Containerfile for missing tools and update `CONTAINER.md` in the same commit; do not edit the common submodule directly. Follow `AGENTS.md` and the common container rules. Run shellcheck, shell syntax checks and workflow YAML validation for relevant changes. Never bake personal GitHub credentials or private data into the image.

The separate Container image workflow builds, smoke-tests and publishes on eligible main/scheduled/manual runs, with PRs tested without publication. At run 48735499434, image and bootstrap/project smoke tests and GHCR publication succeeded. The optional full Playwright check is not inferred merely from that workflow's success; the application CI independently ran both browser engines. The image does not include Android SDK/NDK or Xcode. Use separate mobile build jobs and toolchains.

### 18.5 Engineering governance

Every change should identify requirement IDs, test evidence, known limitations and migration/security implications. Work on the correct repository branch; avoid duplicating existing work. Inspect actual repository state, issues, PRs and CI before implementation. Update `DEVELOPMENT.md` when decisions or implementation status change. Use small coherent commits, retain compatible licenses and document deviations from approved requirements. Do not claim test success until observed; report pending or failed CI explicitly.

## 19. Release gates and delivery roadmap

### 19.1 Milestones

| Milestone | Scope | Current status |
| --- | --- | --- |
| Bootstrap | Shared project, license, CI and initial documentation | Automatically validated |
| v0.1 PoC | EPUB rendering, selection/CFI, initial persistence and export | Browser/Linux automated validation complete; mobile and security assessment remain |
| v0.2 Reading Core | SQLite library/state, adaptive pace, semantic time and typography | Implemented and automated tests green; native device acceptance incomplete |
| v0.3 Obsidian | Managed deterministic export, safe merge and desktop native file operation | Implemented and automatically tested; mobile export/native runtime incomplete |
| v0.4 Sync | Journal, SQLite staging, both provider adapters, EPUB transfer, auth, materialization and real sync | Partial: domain/persistence/adapter contracts implemented; production path not enabled |
| Mobile platform integration | Initialize/build primary targets; native files, secure storage, OAuth, touch/lifecycle | Not initialized; move into active development alongside remaining sync work |
| v1.0 mobile MVP | Complete mandatory reading/export/sync and release validation on iOS/Android | Not release-ready |
| Linux supported release | Native UI, permissions, sync, packaging and distribution validation | Secondary; schedule independently of primary launch |
| Post-MVP LCP | Feasibility, licensing/certification and rights-aware integration | Deferred |
| Post-MVP Adobe DRM | Separate SDK/contract assessment and integration if feasible | Deferred |

This sequencing reflects the newly clarified primary/secondary platform hierarchy. It is a proposed execution order, not a release date or approved sprint commitment. Do not wait until all sync domain work is complete to discover mobile-specific blockers: initialize mobile build targets early, then integrate and verify real platform capabilities incrementally.

### 19.2 Mobile MVP go/no-go gates

| Gate | Mandatory evidence |
| --- | --- |
| G1: Build and installation | Reproducible native build and signed test installation on physical iOS and Android devices. |
| G2: Reading and local data | AC-01 through AC-05 on both platforms, including valid EPUB corpus and lifecycle tests. |
| G3: Highlights and Obsidian | AC-06 through AC-08, native document handling, conflict and permission recovery. |
| G4: Synchronization | AC-09 through AC-13 and AC-15/16 on both providers; real authorization, transfer, materialization, selective availability and conflict UI. |
| G5: Security and privacy | Threat review, native publication/IPC isolation, dependency/licensing review, least privilege and privacy disclosures; AC-14. |
| G6: Reliability and accessibility | Agreed performance/device budgets measured, screen readers and core controls usable, recovery scenarios passed. |
| G7: Distribution | Approved signing, versioning, store metadata, privacy declarations and current platform submission requirements. |

A green frontend/Linux CI is necessary but not sufficient. No gate may be declared complete solely because its code exists or a mock passes. Release owner approval and documented acceptance evidence are required. No schedule or percentage-complete estimate is inferred from the number of source files or commits.

### 19.3 Recommended next implementation increments

1. Establish Android and iOS native project scaffolds and build/smoke pipelines; verify actual WebView, import, SQLite IPC and resume behavior early. Obtain the necessary macOS/Xcode environment and authorized signing setup.
2. Implement native provider configuration and secure credential handling, then Dropbox PKCE and WebDAV consent/probe. Restrict HTTP scope in trusted native code.
3. Implement bounded native binary object transfer, integrate mandatory prepublication preparation, and exercise actual provider conditional writes.
4. Design and implement transactional remote materialization, separate metadata/content availability, explicit conflict resolution and safe local eviction/global removal.
5. Connect orchestration to library-level status/settings, foreground triggers, cancellation and recovery. Verify two-device offline reconciliation on each provider.
6. Implement mobile document save/share/update, touch and lifecycle improvements; test large publications, memory and accessibility.
7. Complete reproducible dependency locking, security assessment, release packaging and physical-device acceptance. Prepare store distribution only after approval.

Each increment should leave the repository buildable and keep incomplete sync operations disabled until the safety and authorization prerequisites are satisfied.

## 20. Traceability and implementation status

This matrix provides a compact requirement-to-code/evidence index. A status of A describes relevant automated evidence only; gaps in platform acceptance remain governed by the preceding sections.

| Requirements | Main implementation / evidence | Status |
| --- | --- | --- |
| PRD-001–006, UX-001–008 | `App.svelte`, `style.css`, browser E2E | A/P; mobile UX unverified |
| UX-009–010 | sync domain only | N for UI |
| UX-017–019, LIB-010–012, LIB-016, OBS-009–015, journal v2 | specified 2026-12-18 and 2026-12-21 | P for LIB-010–012 and journal v2; N for LIB-016 and OBS-009–015 |
| LIB-008, LIB-009, DAV-005 | withdrawn 2026-12-21 (D18); code removed by the R1 and R2 steps of `docs/plans/lp-20261221-app-owned-storage-replan-plan.md` | — |
| UX-011–014, PLAT-001–005 | `engine.ts`, typography tests, Tauri configuration | P; native/mobile acceptance open |
| Library import and identity | `epub-validation.ts`, `storage.ts`, `library-repository.ts`, `library_store.rs` | A; native import runtime and remote availability open |
| Reading navigation and CFI | `engine.ts`, `reader.spec.ts` | A for browser fixtures; native/real-book corpus open |
| Reading time and pace | `chapter-index.ts`, `chapter-time.ts`, `reading-pace.ts`, related tests | A; swipe and language-aware counting pending |
| Highlights and personal notes | `model.ts`, `App.svelte`, engine annotation adapter, Rust state storage | A/P; native selection and conflict projection open |
| OBS-001–007 | `export.ts`, `obsidian-note.ts`, `obsidian-export.ts`, `obsidian_file.rs`, tests | A/I; native interactive workflow not proven |
| OBS-009–011, OBS-015 | `new-note.ts`, `vault-export.ts`, `vault.rs`, `vault_files.rs`, `ExportMenu.svelte`, `NoteSettings.svelte`, tests | A on desktop with mocked IPC; installed and Flatpak runs not proven; mobile N |
| OBS-012–013 | `map-tree.ts`, `map-layout.ts`, `map-canvas.ts`, `map-export.ts`, `vault.rs`, `MapSettings.svelte`, tests | A on desktop with mocked IPC; not opened in Obsidian; mobile N |
| OBS-014 | `quote-note.ts`, `quote-export.ts`, `vault.rs`, `SelectionBar.svelte`, `QuoteSettings.svelte`, tests | A on desktop with mocked IPC; installed runs not proven; the mobile share sheet N |
| OBS-008 | mobile export | N |
| SYN-013–020 | `journal.ts`, `engine.ts`, `persistent.ts`, `sync_store.rs`, `sync_schema.sql`, tests | A for components; P for orchestration |
| SYN-022–023 | `publications.ts`, `publication-providers.ts`, tests | A for domain/contracts; N for native binary transport |
| SYN-024–028 | remote projection, availability, removal, status and scheduling | N/P |
| DBX-001–004, DAV-001–004 | `dropbox.ts`, `webdav.ts`, `providers.test.ts`, `sync-probe.py` | A for simulated protocol; N for production auth/live validation |
| DAT-001–004 | native SQLite and browser repository services; Rust/TS tests | A/P; real-device migration and backup open |
| ARC-001–005 | module boundaries, Tauri commands, CI | P; further service extraction and IPC security needed |
| IOS-001–008, AND-001–008 | shared application baseline only | N/P; native projects and integrations absent |
| SEC-001–008 | CSP, sanitization, typed IPC, validation, safe writes | P; native threat validation and secure credentials open |
| DRM-001–003 | fail-closed EPUB preflight, architectural intent | D beyond current DRM-free support |
| NFR-001–014 | CI and selected regression tests | P; performance, accessibility and reproducibility targets unmeasured |

The inspected baseline's application and container workflows are green. No changes were made to application code or the repository in preparing this document. The specification does not reinterpret existing version labels as published release versions: both npm and Cargo manifests and Tauri config remain at 0.1.0.

## 21. Open decisions and known risks

| ID | Decision / risk | Recommended disposition |
| --- | --- | --- |
| O-01 | Supported iOS/Android versions, target SDK/API and device matrix | Owner approval after verifying toolchain and current distribution requirements. |
| O-02 | Native mobile import/share/Obsidian access mechanism | Prototype both platforms; select least-privilege strategy, keep copy fallback. |
| O-03 | One active sync provider, switching and multi-account behavior | Adopt one provider initially, with explicit destination consent and documented history migration. |
| O-04 | Dropbox app registration, callback and OAuth token lifecycle | Obtain authorized registration; no client secret embedded in public apps. |
| O-05 | WebDAV compatibility and private CA support | Define supported server matrix and mandatory non-destructive probe; no insecure fallback. |
| O-06 | Remote materialization and observed-version consistency | Specify transactional projection and outbox suppression before exposing production sync. |
| O-07 | Remote-only catalog and local eviction | Resolved: journal state of books not in the native catalog (SYN-026); preserve annotations. |
| O-08 | Journal growth / 8 MiB and 20,000-operation limits | Design versioned safe compaction and retention that respects offline devices. No unsafe history pruning. |
| O-09 | EPUB 50 MiB cap and Base64 IPC memory cost | Measure primary devices and implement streaming/staging if required. |
| O-10 | Reading-time chapter policy and multilingual word counting | Test varied TOC structures and scripts; decide nested chapter semantics and segmentation. |
| O-11 | Localization | Define the localization approach (EN/IT, bible §10). Appearance persistence and OS appearance are settled by UX-016. |
| O-12 | External writer race during Markdown replacement | Evaluate platform document coordination and safer update strategies; retain conflict refusal. |
| O-13 | EPUB security boundary and DRM-free font obfuscation | Perform native security review and distinguish permitted obfuscation before changing fail-closed rules. |
| O-14 | Secure credential storage and sync consent | Native trusted configuration and platform secure storage are launch blockers. |
| O-15 | Lockfiles and supply-chain reproducibility | Commit lockfiles, verify pinned Foliate supply chain, add Rust dependency checks and review action pinning. |
| O-16 | Performance budgets, accessibility and battery | Measure on reference mobile devices, approve thresholds and regression suite. |
| O-17 | Backup, retention, deletion and privacy rights | Define user-facing recovery and data-removal behavior, including provider copies and uninstall. |
| O-18 | Store packaging, Linux package formats and version policy | Approve identity, signing, supported channels and versioning before release. |
| O-19 | LCP and Adobe DRM feasibility | Separate legal/commercial/technical decisions after MVP. |
| O-20 | Upstream engine lifecycle | Pin revisions, monitor security and maintain compatibility tests for upgrades. |
| O-21 | Large libraries on mobile | Measure on reference devices, including the per-run bound of 200 cover downloads (LIB-016). |
| O-22 | WebDAV servers without `Range` support | Closed 2026-12-21: no ranged read is used (D18). |
| O-23 | Other formats in a dropped Calibre library (MOBI, AZW3, PDF) | Closed 2026-12-21: no files are discovered (D18). Import of other formats stays post-MVP. |
| O-24 | Series spanning several authors under Author grouping | The folder lives under the author of its lowest-positioned book (LIB-011); confirm in device testing that this reads naturally. |

The most important release risks are not absence of a reader engine: they are the unverified native mobile behavior, incomplete production synchronization/materialization, credentials, and publication isolation. The mobile-first target clarification makes these critical-path items. Numerical NFR thresholds, scheduling policy, exact supported versions and packaging choices in this document are recommendations for approval rather than unilateral final product decisions.

## 22. Glossary and references

### 22.1 Glossary

| Term | Definition |
| --- | --- |
| CFI | EPUB Canonical Fragment Identifier, a structural location within a publication. |
| Spine | EPUB's ordered sequence of reading resources; not necessarily the same as chapters. |
| TOC | Table of contents, used as the current semantic chapter boundary source. |
| WebView | OS-provided web rendering surface hosting the shared frontend. |
| IPC | Typed communication between the frontend and native Rust layer. |
| Local-first | Local data and operation availability independent of the network. |
| Fingerprint | SHA-256 of exact EPUB bytes, used as publication identity. |
| CAS | Compare-and-swap, a conditional write using an expected revision. |
| ETag | WebDAV/HTTP entity tag; a strong ETag is required for journal CAS. |
| Revision | Dropbox's opaque file version identifier or local optimistic storage counter, depending on context. |
| Outbox | Durable staged local mutations recorded transactionally with application writes. |
| Causal parent | Explicit previously observed operation superseded by a new operation. |
| Head | Operation not superseded by any later operation in the known journal. |
| Tombstone | Null-valued causal operation representing deletion without immediate physical file removal. |
| Materialization | Applying a validated journal projection to the local reader's data, preserving causality and conflicts. |
| PKCE | Proof Key for Code Exchange, used to protect public-client OAuth authorization code flows. |
| SAF | Android Storage Access Framework, for user-authorized documents and URIs. |
| Managed region | Checksum-protected Markdown section owned by Minima, separate from manual content. |
| Cover object | `minima-cover-v1-<sha256>`, the cover thumbnail of a book uploaded beside its EPUB object (LIB-016). |
| Vault folder | The Obsidian vault folder the user grants once; every export destination is relative to it (OBS-009). |
| JSON Canvas | Open file format for infinite-canvas data used by Obsidian `.canvas` files, version 1.0 (OBS-012). |
| DRM | Digital rights management; protected publication support is deferred beyond MVP. |
| LCP | Readium Licensed Content Protection. |
| TDD / SOLID / SLAP | Test-driven development, object-oriented design principles, and Single Level of Abstraction Principle. |

### 22.2 Repository evidence

All repository references in this section are pinned to the inspected revision unless explicitly described as a workflow result. Some historical documentation uses outdated status language; the verification in section 1.4 supersedes those historical descriptions for this baseline.

- [Repository baseline](https://github.com/paolo-santucci/minima/tree/e54b2f2dd7c4ee6d98395dc0f534d61d7f9f2a7e)
- [README](https://github.com/paolo-santucci/minima/blob/e54b2f2dd7c4ee6d98395dc0f534d61d7f9f2a7e/README.md)
- [DEVELOPMENT.md](https://github.com/paolo-santucci/minima/blob/e54b2f2dd7c4ee6d98395dc0f534d61d7f9f2a7e/DEVELOPMENT.md)
- [Requirements](https://github.com/paolo-santucci/minima/blob/e54b2f2dd7c4ee6d98395dc0f534d61d7f9f2a7e/docs/requirements.md)
- [Architecture](https://github.com/paolo-santucci/minima/blob/e54b2f2dd7c4ee6d98395dc0f534d61d7f9f2a7e/docs/architecture.md)
- [Proof of concept](https://github.com/paolo-santucci/minima/blob/e54b2f2dd7c4ee6d98395dc0f534d61d7f9f2a7e/docs/poc.md)
- [Reading Core](https://github.com/paolo-santucci/minima/blob/e54b2f2dd7c4ee6d98395dc0f534d61d7f9f2a7e/docs/reading-core.md)
- [Obsidian integration](https://github.com/paolo-santucci/minima/blob/e54b2f2dd7c4ee6d98395dc0f534d61d7f9f2a7e/docs/obsidian.md)
- [Synchronization protocol](https://github.com/paolo-santucci/minima/blob/e54b2f2dd7c4ee6d98395dc0f534d61d7f9f2a7e/docs/sync.md)
- [Sync probes](https://github.com/paolo-santucci/minima/blob/e54b2f2dd7c4ee6d98395dc0f534d61d7f9f2a7e/docs/sync-probes.md)
- [Roadmap](https://github.com/paolo-santucci/minima/blob/e54b2f2dd7c4ee6d98395dc0f534d61d7f9f2a7e/docs/roadmap.md)
- [Native manifest](https://github.com/paolo-santucci/minima/blob/e54b2f2dd7c4ee6d98395dc0f534d61d7f9f2a7e/src-tauri/Cargo.toml) and [frontend manifest](https://github.com/paolo-santucci/minima/blob/e54b2f2dd7c4ee6d98395dc0f534d61d7f9f2a7e/package.json)
- [Tauri configuration](https://github.com/paolo-santucci/minima/blob/e54b2f2dd7c4ee6d98395dc0f534d61d7f9f2a7e/src-tauri/tauri.conf.json)
- [Container guide](https://github.com/paolo-santucci/minima/blob/e54b2f2dd7c4ee6d98395dc0f534d61d7f9f2a7e/CONTAINER.md) and [AGENTS.md](https://github.com/paolo-santucci/minima/blob/e54b2f2dd7c4ee6d98395dc0f534d61d7f9f2a7e/AGENTS.md)
- [Application CI 48735499387](https://github.com/paolo-santucci/minima/actions/runs/48735499387)
- [Container image workflow 48735499434](https://github.com/paolo-santucci/minima/actions/runs/48735499434)
- [Pinned foliate-js revision](https://github.com/johnfactotum/foliate-js/tree/78914aef4466eb960965702401634c2cb348e9b1)

### 22.3 External technical reference pointers

For future implementation and review, consult the official documentation applicable to the selected platform/toolchain version: [Tauri 2](https://v2.tauri.app/), [W3C EPUB 3](https://www.w3.org/TR/epub-33/), [Dropbox developer documentation](https://www.dropbox.com/developers/documentation), [WebDAV RFC 4918](https://www.rfc-editor.org/rfc/rfc4918), [PKCE RFC 7636](https://www.rfc-editor.org/rfc/rfc7636), [Apple developer documentation](https://developer.apple.com/documentation/), [Android developer documentation](https://developer.android.com/), and [MPL-2.0 license](https://www.mozilla.org/en-US/MPL/2.0/). These are reference pointers, not claims that current external platform policies, provider registrations or licensing agreements were independently verified for this draft. Recheck them when implementing the corresponding integration.

---

End of specification — MIN-SPEC-001, revision 1.0 draft for review.
