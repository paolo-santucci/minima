> **Active delta, approved by the owner on 2026-12-18 (D1 to D17, assumptions A1 to A7). Not yet implemented.** Its text is already consolidated into `docs/Minima-Specification.md` and `docs/canon/ui-design-bible.md`; this file stays here as the scope for the short plan that implements it, and is archived when that work is done.

# [SP-SPEC] Delta — Remote library, Obsidian canvas and quote export, Settings

```yaml
# metadata
project: minima
version: 0.1.0
context-priority: high
parent_spec: docs/Minima-Specification.md
amends: docs/Minima-Specification.md, docs/canon/ui-design-bible.md
```

**Date**: 2026-12-18
**Authors**: Claude (from the owner's request and answers in the project thread)
**Approved by**: owner, 2026-12-18
**Status**: approved

This document is a **delta**: it lists what changes in `docs/Minima-Specification.md` (cited as "spec §n") and in the UI design bible (cited as "bible §n"). Requirements not named here are unchanged. When the owner approves it, each change is consolidated into the parent text and this file is archived.

---

> **Amended 2026-12-21 (owner decision D18).** The sync folder is minima's own storage. Remote discovery (D1 second half, D2, A3, A4, LIB-008, LIB-009, DAV-005, provisional identity and `sources`, the "No remote copy" state, AC-17, AC-18) is withdrawn, `Remove from library` deletes no remote object, and covers travel as objects of their own (LIB-016). See [sp-20261221-app-owned-storage-spec.md](sp-20261221-app-owned-storage-spec.md). The text below is kept as approved on 2026-12-18.

## 1. Owner decisions (2026-12-18)

The owner answered the clarification questions in the project thread. These answers are binding for this delta.

| # | Topic | Decision |
|---|---|---|
| D1 | Library source | **Import** stores an EPUB on the device, as today. **Sync** uploads a copy to the remote folder. The remote folder is `Apps/minima` on Dropbox (always lowercase) or the configured WebDAV folder. Any supported ebook placed in that folder **or any of its subfolders** (for example, a whole Calibre library dropped into it) is discovered, its metadata is read, and it appears in the library as available. |
| D2 | Metadata without download | Read only the ZIP index, the OPF and the cover through HTTP range requests. Until it is downloaded, a discovered book is identified by its remote path and revision. Its SHA-256 identity is computed and linked when it is first downloaded. |
| D3 | Dropbox permissions | Keep app-folder access (DBX-001). The app folder is `Apps/minima`. |
| D4 | Note identity | A note is found by `minima_id` in its frontmatter, not by its file name. A template shapes only a new note. Afterwards Minima updates only the managed highlights block, placed where `{{highlights}}` is in the template. |
| D5 | Canvas layout | A mind map: the cover and title in the centre, chapters on a first ring around it, highlights attached to their chapters, and so on outwards. |
| D6 | Canvas re-export | Keep the cards the user moved where they are, keep cards and edges the user added, add new highlights, and remove deleted highlights only if their card was not edited. |
| D7 | Quote export | The settings section the owner called "Export" configures **quote export**. On desktop a quote is written to a configured folder (default: the notes folder). The action is offered on an existing highlight and on a fresh selection, which is saved as a highlight first. On iOS and Android it opens the share sheet. |
| D8 | Grouping and sorting | The user chooses both the grouping and the sort order. Defaults and rules are in §3.3. |
| D9 | Settings and sync | A Settings button in the library header. The sync icon keeps the status and `Synchronize now`; provider setup moves into Settings. All settings stay on the device and are not synchronized. Only EPUB files are read; other files are ignored. |
| D10 | Priority | Everything in this delta is **MVP, Mandatory**. |
| D11 | Icons | View is three rising bars beside a down arrow (V1). On the selection bar, Highlight is a serif *a* on a tint with a solid underline (H2; E-ink: underline only), Add note is a quill over a dotted underline (Q1) and Export quote is a serif “ with the Export arrow (E1). |
| D12 | Export placement | Export acts on the whole book, so it is **not** a reading-bar item. The reading bar has three items: Contents, Highlights, Appearance. One Export button in the book map header opens the export sheet; `Export…` in the library book actions opens the same sheet. Export quote stays on the selection bar. |
| D13 | Library book actions | A long press, right-click or the keyboard menu key on a book opens a sheet with `Export…`, `Remove downloaded copy`, `Clear highlights and notes` and `Remove from library` (LIB-013, §11.2). |
| D14 | Removal | `Remove from library` removes the book permanently from the library on every device. It asks for confirmation, deletes only the copy Minima uploaded, never a file the user placed in the sync folder (A4), and Settings lists `Removed books` with `Restore`. |
| D15 | Reading progress | Each cover shows how much of the book has been read: a thin bar under the cover while in progress, a check mark when finished, nothing when not started. No number is shown (LIB-014, §12.1). |
| D16 | Mark as read | A book becomes finished when the reader turns past its last page, or with `Mark as finished` in the book actions; `Mark as unfinished` undoes it. Synchronized (LIB-015, §12.1). |
| D17 | Metadata placeholders | `authors`, `title`, `year`, `publisher`, `pages`, `genres`, `series`, `number`, `isbn`, `isbn13`, `cover`. `authors` and `genres` are lists and render as YAML lists in frontmatter; `|link` turns items into `[[wikilinks]]` (OBS-010, §4.2). `{{number}}` replaces the earlier `{{series_index}}`. |

### 1.1 Assumptions to confirm

All five were confirmed by the owner on 2026-12-18 (A1 to A3 explicitly, A4 and A5 with the approval of the delta).

- **A1 — Export destination is on the device.** *(confirmed)* Notes, canvases, covers and quotes are written to a folder on the device that the user grants once with the system folder picker (Linux file chooser, Android Storage Access Framework tree, iOS security-scoped bookmark). Writing into the Dropbox or WebDAV account instead is out of scope.
- **A2 — One vault folder, relative destinations.** *(confirmed)* The user grants the **Obsidian vault folder** once. Every destination in Settings (notes, covers, canvases, quotes) is a path relative to it. Reason: JSON Canvas `file` nodes and embeds need vault-relative paths, and one grant means one permission to keep alive on mobile.
- **A3 — Unsupported books are shown, not hidden.** *(confirmed)* A discovered EPUB that is protected (DRM) or malformed appears with an `Unsupported` label and cannot be opened. Hiding it would leave the user wondering why a file in the folder is missing.
- **A4 — Minima never changes the user's files in the remote folder.** It reads them; it writes only its own journal and its own content-addressed copies, as today.
- **A5 — Journal format version 2.** The richer book metadata and the path-to-identity link need new journal fields; v1 accepts no extension fields (spec §10.3). No released client exists, so v2 is introduced with a one-way v1 → v2 upgrade.

---

## 2. Scope changes (spec §2.3)

Add to the MVP scope table, all **Mandatory**:

| Capability | Priority |
|---|---|
| Remote library discovery: every EPUB in the sync folder and its subfolders, with metadata and cover read without a full download | Mandatory |
| Library grouping (author, publication year, title letter) and sorting (publication date, author, title), chosen by the user | Mandatory |
| Series shown as folders when the library holds two or more books of the series | Mandatory |
| Download on first opening, with a visible "not on this device" signifier | Mandatory |
| Book map export as an Obsidian canvas (JSON Canvas 1.0) | Mandatory |
| Single-quote export as a Markdown note, share sheet on mobile | Mandatory |
| Settings view: synchronization, Obsidian note export, map export, quote export, with metadata placeholders in templates | Mandatory |

Spec §2.3 currently says covers and collections "require product approval" (LIB-007). This delta is that approval for covers in the grid, grouping, sorting and series folders. Library **search** stays proposed.

---

## 3. Library (spec §5, bible §6.6)

### 3.1 Sources of books

**LIB-001 (amended).** Books enter the library in two ways:

1. **Import** on a device, unchanged: the EPUB is validated and stored locally. When sync is enabled, the next cycle uploads it as `minima-book-v1-<sha256>.epub` (spec §10.8, unchanged).
2. **Discovery** (new, LIB-008): an EPUB the user places anywhere under the remote folder.

**LIB-008 (new) — Remote discovery.** Each sync cycle lists the remote folder recursively and records every regular file whose name ends in `.epub` (case-insensitive).

- Dropbox: `files/list_folder` with `recursive: true`, continued with the persisted cursor (`list_folder/continue`) on later cycles. DBX-004's cursor workflow becomes required.
- WebDAV: `PROPFIND` with `Depth: 1`, walking collections breadth-first (servers often refuse `Depth: infinity`). A collection whose `getetag` is unchanged since the last cycle may be skipped where the server supplies one.
- Names starting with `.` are skipped, as are Minima's own journal and its `minima-book-v1-*.epub` objects (which are already known by identity).
- Bounds: depth ≤ 16 levels below the root; ≤ 50,000 listed entries; ≤ 10,000 EPUBs. Reaching a bound stops discovery for that cycle with a sanitized `library-too-large` notice; what was found stays.
- Paths are untrusted. A path is kept only if it is relative to the root, has no `..` or empty segment, no backslash, and is at most 1,024 UTF-8 bytes. The path is metadata for addressing the file inside the authorized folder, never a local path.
- Other file types, including Calibre's `metadata.opf` and `cover.jpg`, are ignored (D9).

**LIB-002 (amended) — Identity.** Exact-byte SHA-256 stays the publication identity. A discovered book that has not been downloaded has a **provisional identity**: provider, path and revision (Dropbox `rev`, WebDAV strong ETag) plus size. When it is first downloaded, its SHA-256 is computed and the provisional entry is **linked** to that identity:

- If the SHA-256 is new, a book entry is created with that identity.
- If it already exists (the same bytes were imported elsewhere, or the file is a copy), the entry merges into the existing book; highlights and progress are kept, and the library shows one book.
- The link (path + revision → SHA-256) is published in the journal (§6.1), so other devices merge the entry without downloading it.

A changed revision of the same path is treated as a different file, consistent with "a revised edition is a distinct publication". The old linked book, its highlights and its local bytes are kept.

### 3.2 Metadata extraction without a full download

**LIB-009 (new).** For each discovered, unlinked file, Minima reads with HTTP range requests (Dropbox `files/download` and WebDAV `GET`, both with `Range`):

| Step | Read | Bound |
|---|---|---|
| 1 | End of the ZIP (end-of-central-directory record and comment) | last 64 KiB |
| 2 | Central directory | ≤ 2 MiB |
| 3 | `META-INF/container.xml` | ≤ 64 KiB inflated |
| 4 | Package document (OPF) | ≤ 1 MiB inflated |
| 5 | Declared cover image | ≤ 5 MiB, then thumbnailed per LIB-003 |

- The per-file total is ≤ 8 MiB of transfer. A server that answers a range request with `200` (whole body) is read only up to the step's bound and the step is abandoned. In that case the file falls back to a **transient full download** (≤ 50 MiB, spec §5.2), whose bytes are used for extraction and identity and then discarded; the book stays remote-only.
- The structural and protection checks of spec §5.2 that the central directory allows (entry count, declared sizes, path rules, `encryption.xml`, `rights.xml`, `license.lcpl`, encrypted entries) run at step 2. A failure marks the book `Unsupported` (A3) and stops extraction.
- XML is parsed with DTDs and external entities disabled. All metadata is plain text (LIB-003).
- Extraction runs in the sync session, single-flight, cancellable and bounded per cycle (≤ 200 files per cycle). It never blocks reading.

**LIB-003 (amended) — Stored metadata.** In addition to title, author, original filename and fingerprint, the catalog stores:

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

`published` is the date the EPUB declares, often the edition's date rather than the first publication; the specification makes no stronger claim. Cover thumbnails stay device-local and are never synced (unchanged). A remote-only book gets its thumbnail from step 5. Each device makes its own.

### 3.3 Grouping and sorting

**LIB-010 (new; supersedes the sorting part of LIB-007).** The library grid can be **grouped** and **sorted**. Both choices are the user's and persist on the device (`minima.library-view.v1`, not synced).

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
- Group headings are plain text in the bible §6.6 heading style.
- Continue reading stays above the groups, unchanged.
- The grid heading `Library · N books` counts books, not folders.

### 3.4 Series folders

**LIB-011 (new).** Books whose `series` values match (case- and accent-insensitive, trimmed) form a series.

- A series is shown as a **folder** only when the library holds **two or more** of its books. A series with a single book shows that book as an ordinary cover.
- The folder sits in the group of its book with the **lowest series position**, and sorts among the other cards by that book's sort key.
- Inside the folder, books are ordered by `seriesIndex` ascending. Books without an index follow, by `titleSort`. Equal indexes are ordered by `titleSort`.
- Remote-only books count toward the two-book threshold and carry their own signifier inside the folder.

### 3.5 Availability and first-open download

**LIB-012 (new; refines LIB-006, SYN-026).** Opening a book that is not on the device **is** the explicit download request. No separate download step exists.

> **Note (2026-12-20):** "does not upload again" now holds only while the linked source file stays listed in the sync folder. When it is removed or changed, a device that holds the book uploads and verifies its own copy on the next synchronization ([remote discovery specification](archive/sp-20261220-library-remote-discovery-spec.md) §5.4).

| State | Cover signifier (bottom trailing corner) | Tap |
|---|---|---|
| On this device | none | opens the book |
| Not on this device | cloud icon | downloads, verifies, then opens |
| Downloading | cloud icon inside a determinate progress ring | cancels after confirmation-free toast `Download cancelled` |
| Download failed | cloud icon with `!` | retries |
| Unsupported | `Unsupported` label, no cloud | explains why it cannot be opened |

- Download verifies size, SHA-256 (linking per LIB-002) and the full spec §5.2 preflight, then installs through the existing guarded selected-download path (spec §10.8, SYN-023). It never goes through ordinary import.
- Offline, a not-on-device book explains: `This book isn't on this device yet. Connect to download it.` Nothing else changes.
- The cover's accessible name includes its state (for example "Il nome della rosa, Umberto Eco, not on this device").
- A remote file that disappears: if it was never downloaded and has no annotations, its entry is removed at the next cycle. If it was downloaded, the local copy, highlights and progress stay, the book is marked `No remote copy` in its actions, and Minima does **not** upload it again (the user may have deleted it on purpose). `Remove downloaded copy` is then unavailable, because it would be the only copy (spec §5.3).

---

## 4. Export (spec §9)

### 4.1 Vault folder and destinations

**OBS-009 (promoted from proposed to required, amended by A1/A2).** In Settings the user grants the **vault folder** once:

- Linux: native folder chooser; the native side stores the path, the WebView sees only its display name.
- Android: Storage Access Framework tree URI with a persisted permission.
- iOS: document picker in folder mode with a security-scoped bookmark.

Every destination (notes, note covers, canvases, map covers, quotes) is a **relative path** inside the vault: no leading `/`, no `..`, no empty segment, each segment sanitized with the OBS-001 rules. Missing folders are created on first write. Grants and paths are device-local and never synced. A revoked or stale grant yields the `denied` outcome and asks the user to choose the vault again; no export silently falls back to another location.

**OBS-007 (amended).** Writes go only inside the granted vault, using the existing guarded write: a no-clobber create for new files, and for updates a bounded read, a final comparison and a same-directory temporary file. The JavaScript side names a destination by its setting key and a sanitized file name, never by an absolute path.

**OBS-008 (amended).** Without a vault grant, the existing behaviour is the fallback: the desktop save dialog, and on mobile the share sheet with the file. (Amended 2026-12-26: the dialog and the share sheet are rows of their own. `Save to vault` and `Export map` without what they need open Settings at the section that holds it; the map also needs a canvas folder, the note does not.)

### 4.2 Templates and placeholders

**OBS-010 (new).** Templates use `{{name}}` placeholders. An unknown placeholder is rejected when the template is saved, with an inline error naming it. `\{{` writes a literal `{{`. A placeholder with no value renders as an empty string. Inside YAML frontmatter, a value is escaped for a YAML double-quoted string. In a file name, it is sanitized per OBS-001. In the body, it is plain text with marker escaping (OBS-006).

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

Title templates are single-line. The rendered name is ≤ 120 UTF-8 bytes before the extension. An empty result falls back to the OBS-001 name.

**OBS-016 (new, owner decision, 2026-12-28) — Highlight template.** What each highlight looks like inside the managed block comes from the highlight template. Default, the format used until then:

```markdown
> {{highlight}}
{{#note}}

{{note}}
{{/note}}
```

- `{{highlight}}` is the passage and is required. `{{note}}`, `{{chapter}}`, `{{highlight_id}}`, `{{created}}` and the book's placeholders are accepted too, except `{{cover}}` and `{{export_date}}`: with the second, every note would change every day.
- `{{#name}}` and `{{/name}}`, each alone on its line, are a section: the lines between them are left out when that value is empty. Sections nest.
- A line that starts with a quote prefix (`>`, `> >`) repeats it on every line of its values, so a passage or a note of several lines stays in its callout.
- minima still writes the chapter headings, the `<!-- minima:… -->` marker and the empty line after each highlight.
- Unlike the note template, it applies to existing notes: the managed block is written anew at the next export. A block edited by hand is still refused.

**OBS-017 (new, owner decision, 2026-12-28) — Link to a highlight.** `{{minima_link}}`, in the highlight and quote templates, is `minima://highlight/<book SHA-256>/<highlight UUID>`. Both ids are the same on every synchronized device. No default template uses it.

- Opening the link opens the book at the highlight, on Android, iOS and Linux, whether minima is running or not. Another open book is closed first. The question about the reading position, when there is one, comes before.
- A highlight that was deleted, or merged into another, leaves the book where it was and says so. A book that is not on the device is reported; nothing is downloaded.
- A link waits while work is under way, a question is open or a book's details are being edited.
- Any application may open such a link. It only chooses what is shown, and a malformed one is dropped.
- On Linux a second start of minima hands its link to the running window and ends.

### 4.3 Book note (amends OBS-001, OBS-002)

**OBS-001 (amended, D4).** A **new** note's file name comes from the note title template (default `{{title}} - {{author}}`). A name that is taken by a file with a different `minima_id` gets ` (2)`, ` (3)` … The SHA-256 suffix is no longer part of the name.

**OBS-002 (amended, D4).** A new note is rendered from the note template. Default, equivalent to today's output plus a cover:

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

**OBS-015 (new) — Finding an existing note.** Minima looks for the book's note in this order:

1. The device-local remembered relative path for the book, if the file there still has the matching `minima_id`.
2. A scan of the notes folder and its subfolders, bounded to 5,000 `.md` files and to the first 16 KiB of each, for frontmatter `minima_id` equal to the book's.

If exactly one note is found, it is merged under the unchanged OBS-003 to OBS-006 rules, and its file is never renamed. If none is found, a new note is created. If more than one is found, the export is `refused` with `Two notes claim this book. Keep one and export again.` Changing a template never rewrites existing notes.

### 4.4 Covers

**OBS-011 (new).** When a cover folder is set, export writes the EPUB's declared cover image, at original resolution and ≤ 5 MiB, as `<rendered title>.<ext>`. The extension comes from the magic bytes (JPEG, PNG, WebP or GIF). The note and the map each have their own cover folder; when both point to the same folder, one file serves both. An existing file with identical bytes is `unchanged`. An existing different file is **kept**, because the user may have replaced it. `{{cover}}` then points to that file. The book must be on the device to export (true whenever it is open).

### 4.5 Book map as canvas

**OBS-012 (new) — Output.** `Export map` writes a JSON Canvas 1.0 file (`.canvas`) into the canvas folder, named by the canvas title template (default `{{title}} - Map`). It is a radial **mind map** (D5):

- **Centre:** one text node holding `![[{{cover}}]]` (when a cover was exported), the title as a heading and the author.
- **Ring 1:** the top-level TOC entries, with or without highlights, in reading order, clockwise from 12 o'clock.
- **Ring 2 and further:** nested TOC entries, with or without highlights, attached to their parent entry.
- **Highlights:** one text node per highlight: the passage in italics, then the personal note, then a link back as `minima` text, not a URI. Each is attached to the deepest TOC entry that contains it and placed outward from it.
- **Edges:** parent → child, `toEnd: "none"`, sides chosen by angle. No preset colours; Obsidian's theme applies.
- **Layout:** a deterministic radial tree. Each node gets an angular sector proportional to the number of highlights beneath it, where a chapter without any counts as one. Ring radii grow with the widest card on the inner ring. Highlight cards are 400 px wide, with height estimated from text length. A first export has no overlapping Minima nodes.
- Every TOC entry has a node (owner decision, 2026-12-27; before, chapters without highlights were omitted). Only an entry with neither a title nor anything beneath it is left out. A book without highlights exports the centre node and its chapters.

**OBS-013 (new) — Re-export (D6).** Minima nodes and edges use ids `minima:<kind>:<key>:<h>`. `kind` is `book`, `toc` or `hl`. `key` is the book SHA-256, the TOC href or the highlight UUID. `h` is the first 16 hex digits of SHA-256 over the text Minima generated for that node. On re-export Minima reads the existing file (≤ 8 MiB, valid UTF-8 JSON) and:

| Existing element | Action |
|---|---|
| No `minima:book:<this book>` node, or JSON invalid | `refused`; the file is untouched; the user can export to a new file |
| Minima node whose text still hashes to `h` (unedited) | text updated to current content, id renamed with the new `h` (every edge referring to it follows), **position, size and colour kept** |
| Minima node whose text was edited | left exactly as it is; reported as kept |
| Unedited Minima node whose highlight or chapter no longer qualifies | removed with the edges that touch it |
| Edited node whose highlight was deleted | kept |
| New highlight or chapter | added in free space in its parent's sector |
| User node or edge (id without `minima:`), unknown fields | preserved byte-for-byte in meaning; key order may change |

Output is deterministic for the same input. Identical output does not rewrite the file. Replacement uses the OBS-007 guarded write. The outcome reports added, updated, kept-because-edited and removed counts in one toast line, for example `Map updated · 3 added · 1 kept as you edited it`.

### 4.6 Quote export

**OBS-014 (new, D7).** The selection bar (bible §6.4) gains `Export quote`, a 48 px icon action using the Export icon.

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

- Key: `E` exports the active selection or highlight (bible §6.4 keys).

### 4.7 Export sheet (bible §6.2, §6.3.1)

*(Amended by D12, see §11.1: the sheet opens from the book map header and the library book actions, not from the reading bar.)*

The export sheet lists, where supported: `Save to vault` (note), `Export map`, then the existing fallbacks. With a vault grant, `Save to vault` and `Export map` write directly with no dialog. Every action returns the existing typed `ExportOutcome`.

---

## 5. Settings (new; amends spec §4.1, UX-009, bible §6.6, §6.8)

**UX-017 (new) — Settings view.** The library header gains a `Settings` icon button (gear, 24 px line icon, accessible name `Settings`) after sync and import. It opens a full-screen settings page in the bible §6.8 style (chrome tokens, plain form, full sentences), with a back action. Sections, in order:

1. **Synchronization** — today's UX-009 content (provider choice, authorization, folder, status, disconnect) moves here. The header sync icon stays: it shows the state and opens a small panel with the full status and `Synchronize now` (spec §4.1 amended).
2. **Obsidian** — `Vault folder` (system picker; shows the folder name or `Not chosen`), `Notes folder`, `Covers folder` (empty = do not export covers), `Note title template`, `Note template`.
3. **Book map** — `Canvas folder`, `Covers folder`, `Canvas title template`.
4. **Quote export** (the owner's "Export") — `Quotes folder` (default: same as notes), `Quote title template`, `Quote template`.

- Folder fields are relative-path text fields with a `Choose` button that opens the picker inside the vault where the platform allows. Folders are disabled until a vault is chosen.
- Template fields are textareas (≥ 64 px, UX-014) with an expandable `Placeholders` list taken from §4.2, inline validation, and `Reset to default`.
- Changes save on input, with no Save button, matching the appearance panel.
- Persistence: a device-local native SQLite table `settings` (`key TEXT PRIMARY KEY`, `value TEXT` JSON) with no sync trigger and no outbox capture. The vault grant lives only on the native side. Browser preview uses `localStorage` `minima.settings.v1` and has no vault (download fallback).

**UX-018 (new) — Library view sheet.** The `Library · N books` heading row gains a trailing `View` button. It opens a sheet (bible §6.3.1 pattern) with two radio groups, `Group by` (Author · Publication year · Title) and `Sort by` (Publication date · Author · Title), plus an order switch (Ascending · Descending). Changes apply immediately. These are view choices, so they sit beside the grid and not in Settings.

**UX-019 (new) — Series folder.** A folder card shows the cover of its first book over two 1 px offset frames (a stack), the series title (page serif, 13 px, two lines at most) and `N books`. Tapping opens a full-screen list in the grid style with a back action, the series title as heading, and the LIB-011 order. Long-press on a folder offers nothing in this delta.

**UX-002 (amended).** Populated library: Continue reading, then the grouped grid (LIB-010) with folders (LIB-011) and availability signifiers (LIB-012).

### 5.1 Bible changes (to consolidate)

- §6.6 header: wordmark, then `Synchronization`, `Import EPUB` and `Settings` icon buttons.
- §6.6: add the group headings, the `View` button and sheet, the series folder card, and the cover signifier: a 28 px `page.card` disc with a 1 px `page.rule` edge holding a 16 px cloud line icon in `page.ink-muted`, a 2 px `page.accent` progress ring while downloading, `!` in `chrome.danger` on failure. E-ink: a white disc, black edge and icon, no ring animation (percentage text instead).
- §6.4: add `Export quote` to both selection-bar variants, and the `E` key. Icons per D11.
- §6.8: Settings page sections and the template field pattern.
- §5 icon list: add a gear for Settings and the View icon (D11: bars and arrow, replacing the sliders first proposed), and the selection-bar glyphs of D11.
- §6.2, §6.3, §6.3.1, §6.6: export placement and book actions per D12 to D14 (§11).
- Copy (§10): `Settings`/`Impostazioni`, `View`/`Vista`, `Group by`/`Raggruppa per`, `Sort by`/`Ordina per`, `Author`/`Autore`, `Publication year`/`Anno di pubblicazione`, `Title`/`Titolo`, `Publication date`/`Data di pubblicazione`, `Not on this device`/`Non su questo dispositivo`, `Unsupported`/`Non supportato`, `Export quote`/`Esporta citazione`, `Export map`/`Esporta mappa`.

---

## 6. Synchronization and providers (spec §10, §11)

### 6.1 Journal format version 2 (A5)

The `book` operation value grows from `{title, author, filename}` to:

```json
{
  "title": "…", "subtitle": null, "titleSort": "…",
  "authors": [{"name": "…", "sort": "…"}],
  "published": "1980", "series": null, "seriesIndex": null,
  "publisher": null, "language": "it", "isbn10": null, "isbn13": null,
  "subjects": [], "pages": null,
  "filename": "…",
  "sources": [{"path": "Calibre/Umberto Eco/Il nome della rosa (12)/Il nome della rosa - Umberto Eco.epub",
               "revision": "…", "size": 1234567}]
}
```

- `sources` records the remote paths and revisions whose bytes hash to this book (LIB-002 linking). Merging keeps the union of sources across concurrent heads; a source disappears only in a later operation that observed it.
- The journal file becomes `minima-journal-v2.json`. A v2 client reads a v1 journal, upgrades it in one conditional write, and keeps the v1 file. A v1 client finds no v2 journal it understands and stays as it is (fail closed). Canonical encoding and bounds rules (spec §10.3, O-08) are unchanged; per-field bounds: strings ≤ 1,024 bytes, ≤ 32 authors, ≤ 16 sources per book.
- Unlinked discovered files are **not** journalled. Each device keeps them in a device-local `remote_files` table (§7) and rediscovers them by listing.

### 6.2 Changes to existing requirements

- **§10.3 (amended).** The remote folder may also hold user files in any subfolder structure. Minima's own objects keep their flat names at the root. Minima never creates, renames, moves or deletes a file it did not create (A4).
- **SYN-001 (amended).** Also keep discovered books' metadata consistent through `sources`.
- **SYN-026 (amended).** Opening is the explicit download (LIB-012). The open `books.data NOT NULL` issue (O-07) is resolved by the separate `remote_files` table for discovered files plus the existing "known to the journal, not in the native catalog" state for journalled books.
- **DBX-001 (amended, D3).** App-folder access; the app is registered with the lowercase name `minima`, so the folder is `Apps/minima`. Scopes: `files.metadata.read`, `files.content.read`, `files.content.write`.
- **DBX-004 (amended).** `list_folder` (recursive) and `list_folder/continue` with a persisted cursor are required; a `reset` error restarts the listing.
- **DAV-005 (new).** WebDAV discovery uses `PROPFIND Depth: 1` with a bounded multistatus response (≤ 4 MiB per collection), and `GET` with `Range` for LIB-009. The non-destructive probe (DAV-003) also checks that a range `GET` on the probe object answers `206` with the exact `Content-Range` (an optional step: any failure records "not supported" and never fails the setup; Dropbox is assumed, not probed); if it does not, discovery still works but uses the transient full-download fallback, and the settings page says so.
- **§11.4 / native binary transport (amended).** The transport today accepts only content-addressed names. It gains two read-only operations, both bound to the approved provider and folder: `list` (paginated, bounded as LIB-008) and `read_range(path, offset, length)` (≤ 5 MiB per call, path validated per LIB-008). Full-file `download` accepts a validated discovered path as well as a content-addressed name. **Writes are unchanged**: journal and create-only content-addressed EPUBs only.

---

## 7. Data model (spec §12)

| Change | Detail |
|---|---|
| `BookMetadata` (amended) | adds the LIB-003 fields; `author` stays as the joined display form for compatibility |
| `books` (amended, migration) | adds nullable columns `subtitle`, `title_sort`, `authors_json`, `published`, `series`, `series_index REAL`, `publisher`, `language`, `isbn10`, `isbn13`, `subjects_json`, `pages INTEGER`; filled from the stored EPUB on migration, in bounded batches |
| `remote_files` (new) | `provider`, `path`, `revision`, `size`, `provider_file_id` (Dropbox `id`, nullable), `metadata_json`, `status` (`pending`, `ready`, `unsupported`, `failed`, `no-remote-copy`), `fingerprint` (nullable, set on linking), `seen_at`; primary key (`provider`, `path`, `revision`) (schema v6: a changed revision is a new row; `no-remote-copy` keeps a linked row the provider no longer lists) |
| `discovery_state` (new) | per provider: Dropbox cursor, WebDAV collection ETags, last full listing time, `relist_marker` (sweep marker of a listing in progress), `last_full_verification_at` (last walk that listed every collection itself), `scope` (hash of kind, destination and grant), `walk_json` (persisted WebDAV queue), `range_supported` (schema v7; whether the connection probe's ranged read of its own object answered the exact `206`, NULL if never probed; set by the probe, not cleared by a change of scope) |
| `remote_thumbnails` (new, schema v7) | `provider`, `path`, `revision`, `mime`, `bytes` (at most 256 KiB); primary key (`provider`, `path`, `revision`); the device-local cover thumbnail of a discovered file (LIB-009 step 5); deleted with its `remote_files` row, or when that row is kept as `no-remote-copy` |
| `settings` (new) | §5; device-local, no trigger |
| `note_destinations` (new) | `book_id`, `kind` (`note`, `canvas`), relative path; device-local memory for OBS-015 step 1 |

All new tables are device-local caches or preferences: no sync trigger, no outbox capture. Migrations are versioned and non-destructive (spec §12.2).

---

## 8. Security and privacy (spec §15)

- **SEC (amended).** The new read surface (listing, range reads) is restricted natively to the approved provider and folder. Remote paths, ZIP central directories, OPF XML and cover bytes are untrusted input with the bounds above. No remote value can name a local path.
- Templates are user content. Rendering cannot produce a path outside the vault: file names are sanitized after rendering, and folders are validated relative paths.
- The vault grant is the narrowest grant the platform offers. No broad storage permission is requested (OBS-008 unchanged).
- Discovery reads only the user's own sync folder. Nothing leaves the device except requests to the chosen provider. No telemetry.

---

## 9. Acceptance tests (add to spec §18.2)

| ID | Scenario | Expected |
|---|---|---|
| AC-17 | A Calibre-style tree (`Author/Title (id)/book.epub`, three levels, 30 books, 2 protected) is dropped into the remote folder | After one cycle: 28 books appear as not on this device with title, author and cover, 2 as `Unsupported`; transfer ≤ 8 MiB per book with a range-capable fake server; no file in the folder is written |
| AC-18 | Range ignored by the server | Metadata still appears through the transient full download; bytes are not kept |
| AC-19 | Open a not-on-device book | Download with progress, verification, open; offline shows the explanation and changes nothing |
| AC-20 | The same EPUB is imported on device A and found in a subfolder on device B | After A syncs and B opens or lists, one book with A's highlights |
| AC-21 | Grouping × sorting matrix on a fixture library with missing dates, several authors, accents and digits | Groups and orders match §3.3 exactly |
| AC-22 | Series with 1, 2 and 3 books, missing and equal indexes, a series spanning two authors | Folders only for ≥ 2, order per LIB-011, folder placed per its lowest position |
| AC-23 | Note export with a custom template, twice, then the template changed | First: new note at the templated name; second: `unchanged`; after the change: existing note updated in place, not renamed |
| AC-24 | Note moved to a subfolder of the notes folder in Obsidian | Found by `minima_id` and updated; two notes with the same id → `refused` |
| AC-25 | Canvas export, user moves two cards, edits one, adds a card and an edge; then one highlight is added and two deleted (one of them the edited card) | Moved cards keep positions; edited card kept; user card and edge kept; new card added; the unedited deleted card removed |
| AC-26 | First canvas export of a book with 40 highlights in 12 nested chapters | Valid JSON Canvas 1.0; no overlapping Minima nodes; deterministic bytes |
| AC-27 | Quote export on Linux with a vault, without a vault, and on mobile | File in quotes folder / save dialog / share sheet with text and `.md`; cancel shows nothing |
| AC-28 | Invalid template (unknown placeholder, no `{{highlights}}`, two `{{highlights}}`) | Cannot be saved; inline error names the problem; the previous template stays in effect |
| AC-29 | Vault grant revoked (Android SAF, iOS bookmark stale) | `denied`; Settings asks to choose the vault again; nothing written elsewhere |

Unit tests come first (TDD) for: path validation, ZIP-tail and central-directory parsing, OPF metadata extraction (EPUB 2, EPUB 3, Calibre), grouping and sorting, series folding, template parsing and rendering, note lookup, the radial layout, canvas merge, and journal v1 → v2. The pure modules live outside `App.svelte` (NFR-10, AGENTS.md modularity).

---

## 10. Traceability and open decisions (spec §20, §21)

| Requirement | Status at this delta |
|---|---|
| LIB-008 to LIB-015, UX-017 to UX-019, OBS-009 to OBS-015, journal v2 | N (specified, not implemented) |
| DAV-005 | P (native listing, ranged reads and the range probe exist and are tested; nothing in TypeScript calls them yet) |
| LIB-001 to LIB-003, LIB-006, LIB-007, OBS-001, OBS-002, OBS-007, OBS-008, SYN-001, SYN-026, SYN-027, DBX-001, DBX-004, UX-002, UX-005, UX-009, §10.3, §11.4 | amended as above |

Open decisions added or changed:

| ID | Decision | Recommended disposition |
|---|---|---|
| O-07 | Remote-only catalog | Resolved by `remote_files` + journal state (§6.2) |
| O-20 | Assumptions A1 to A5 | Confirmed 2026-12-18 (renumbered O-21 to O-24 in the parent spec drop this row) |
| O-21 | Large libraries on mobile (10,000 EPUBs, data use of first discovery) | Measure on reference devices; the per-cycle bound of 200 extractions may need tuning |
| O-22 | WebDAV servers without `Range` support | Collect in the DAV-004 server matrix |
| O-23 | Other formats in a dropped Calibre library (MOBI, AZW3, PDF) | Ignored in MVP per D9; revisit post-MVP |
| O-24 | Series spanning several authors under Author grouping | The folder lives under the author of its lowest-positioned book (LIB-011); confirm in device testing that this reads naturally |

---

## 11. Amendments after approval (owner decisions D11 to D14, 2026-12-18)

The owner approved these the same day, after reviewing the mockups. They are consolidated into the parent spec (UX-002, UX-005, LIB-006, LIB-013, §9.5.4, SYN-027, AC-30 to AC-32) and the bible (§5 icon token, §6.2, §6.3, §6.3.1, §6.4, §6.6, §6.8, §10).

### 11.1 Export placement (D12; amends UX-005, §4.7, bible §6.2 and §6.3)

- The reading bar has three items: Contents, Highlights and Appearance. Reason: the bar belongs to the page; export acts on the whole book and is used about once per book (Hick, Fitts, progressive disclosure in the reference wiki).
- The book map header gains one `Export` icon button in its trailing corner. It opens the export sheet over the map: `Save to vault`, `Export map`, then the other actions the platform supports.
- `Export…` in the library book actions opens the same sheet.
- `Export quote` (OBS-014) stays on the selection bar because it acts on the passage in view.

### 11.2 Library book actions (D13, D14; new LIB-013, refines LIB-006 and SYN-027, bible §6.6)

A long press (touch), right-click or keyboard menu key (Linux) on a book card opens a sheet headed by the book's title, author and state. A tap only opens the book. No action buttons sit on the grid.

| Action | Shown when | Effect | Safeguard |
|---|---|---|---|
| `Export…` | The book is supported | Opens the export sheet. | None |
| `Mark as finished` / `Mark as unfinished` | The book is supported | Sets or clears the finished state (LIB-015). The reading position does not move. | None; each undoes the other |
| `Remove downloaded copy` | A local copy exists and a remote copy is known | Evicts the local file only. Highlights, notes and progress stay; the card shows `Not on this device` again. | None; opening the book downloads it again |
| `Clear highlights and notes` | The book has at least one | Publishes a tombstone for every highlight and note of the book. Reading progress stays. | Confirmation that states the counts |
| `Remove from library` | Always, including `Unsupported` entries | Publishes a book tombstone, evicts local copies and deletes the remote object only if Minima uploaded it. A file the user placed in the sync folder is never changed (A4); discovery ignores it while the tombstone stands. | Confirmation naming the book |

- The two destructive actions come last, set apart and in the danger colour. Rows that do not apply are left out.
- Settings → Synchronization lists `Removed books`, each with `Restore`, which clears the tombstone so that the next discovery cycle lists the book again.
- Series folders offer no actions.

### 11.3 Acceptance tests (add to spec §18.2)

| Scenario | Expected result |
|---|---|
| AC-30: Remove downloaded copy of a synchronized book | Local file gone, card shows `Not on this device`, highlights and progress intact, no tombstone published; opening downloads it again |
| AC-31: Clear highlights and notes, confirmed on device A | Confirmation states the counts; after sync, device B shows none; reading progress unchanged on both; Cancel changes nothing |
| AC-32: Remove from library a book the user placed in the sync folder, then Restore | After confirmation the book disappears on A and, after sync, on B; the user's file is byte-identical in the folder; `Removed books` lists it; `Restore` brings it back at the next discovery cycle |

---

## 12. Reading progress, finished books and metadata placeholders (owner decisions D15 to D17, approved 2026-12-18)

Consolidated into the parent spec (LIB-003, LIB-014, LIB-015, OBS-010, §10.3.1, §10.4, §12, AC-33 to AC-36) and the bible (§6.6, §6.8, §10). The placeholder table, the list and link rules and the default note template in §4.2 and §4.3 above already carry D17.

### 12.1 Reading progress and finished books (new LIB-014, LIB-015; bible §6.6)

| State | Signifier on the card | Accessible name adds |
|---|---|---|
| Not started | nothing | nothing |
| In progress | a thin bar under the cover, filled to the fraction read | `42% read` |
| Finished | a check mark in the cover's leading bottom corner; no bar | `finished` |

- The `progress` journal value gains `fraction` (0 to 1, three decimals). The card uses this device's progress, or the latest `readAt` among devices if the book was never read here, so a book that is not on the device shows progress too.
- No percentage, streak, count or goal is displayed (NG1). Series folders show no progress.
- A new `finished` entity (`<bookId>/finished`, payload `finishedAt`, tombstone = not finished) is set automatically when the reader turns forward past the last page, or by `Mark as finished` in the book actions, after `Export…`. `Mark as unfinished` publishes the tombstone. Neither moves the reading position nor asks for confirmation. On a concurrent conflict, finished wins.

### 12.2 Metadata for the placeholders (amends LIB-003, journal v2, data model)

- `isbn` splits into `isbn10` and `isbn13`; one is derived from the other when the rules allow it.
- New `subjects[]` from `dc:subject` (placeholder `{{genres}}`) and `pages` from `schema:numberOfPages`, else the `page-list` length, else empty.
- **Assumption A6 (confirmed 2026-12-18):** when the EPUB declares no page count, `{{pages}}` is empty. Minima does not estimate one, because its own page count depends on the screen and type size.
- **Assumption A7 (confirmed 2026-12-18):** links are chosen in the template with `|link`, per placeholder, and not with a switch in Settings. This adds no setting and lets authors be links while genres stay plain.

### 12.3 Acceptance tests (add to spec §18.2)

AC-33 (progress bar on a not-downloaded book after sync), AC-34 (finished state by last page and by hand, both ways, position unchanged), AC-35 (default template gives YAML list properties and number properties), AC-36 (`|link` output and sanitization). Full wording is in the parent spec §18.2.
