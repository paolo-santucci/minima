> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-SPEC] Annotation bar, note sheet, Remove with Undo and overlap merge (Milestone A, FR-28)

```yaml
# metadata
project: minima
version: 1.0.0
context-priority: high
parent_spec: null  # path to LP-spec if this SP derives from a long-plan phase
milestone: null    # milestone number from LP-plan, if applicable
```

**Date**: 2026-12-24
**Authors**: sp-pm · sp-architect · sp-qa
**Approved by**: <name, YYYY-MM-DD> · <name, YYYY-MM-DD>
**Status**: archived
**Archived-date**: 2026-12-24
**Plan ref**: `docs/plans/sp-20261224-annotation-bar-note-sheet-merge-plan.md`

---

## 1. Context & Problem

<!-- OWNER: sp-pm. No other agent modifies this section.
     Why does this work exist? What user or system problem does it solve?
     Be specific: who is affected, how often, what breaks or is missing.
     If parent_spec is set, ground this section in the parent's §1 and the
     relevant milestone's FRs — do not reinvent context. -->

This spec delivers Milestone A of the UI conformance work (FR-28; bible §6.4 and §9.1). Today the reader makes a highlight with a floating "Highlight selection" button. There is no bar for an existing highlight, no note sheet in the reader, no keys, no right-click and no overlap handling. A selection that overlaps a highlight creates a duplicate, because `highlight()` in `src/App.svelte` dedupes only on exact CFI equality. Removal with a deferred-commit Undo exists only for the book map Delete, through one `removal: Highlight | null` slot.

**Who is affected.** The focused reader, on every highlight made while reading, on every session. Duplicate and overlapping highlights fragment notes and clutter the book map. The floating button is a permanent-looking control that competes with the text (product vision NS, P1, D2).

**What this adds.** (1) The selection/annotation bar replaces the floating button. (2) The note sheet, a compact bottom sheet that saves on every change. (3) `Remove` with the `Highlight removed` Undo toast, sharing the book map's deferred-commit path. (4) Overlap merge with joined notes, a surviving ID and a full Undo. It also migrates about 12 e2e assertions that name the removed button.

**Binding constraints from the code assessment.**
- A merge changes the removal slot from one highlight to a set. The survivor is not persisted before the toast ends, so Undo creates no sync operation.
- The journal validator caps note and text at 200000 characters and cfi at 8192. A merge can exceed a cap and stall that book's sync, so a merge at the cap is refused (FR-31).
- The book map Delete and the bar Remove share one `deleteHighlight` path.
- A new pure module (for example `src/lib/highlight-merge.ts`) holds the overlap, touch and containment logic. Strings go into a new annotation catalog in `src/lib/strings.ts`.
- No new native IPC command is expected: a merge is a note edit on the survivor plus deletes of the others, with stable IDs, tombstones and echo suppression unchanged.

**In scope.** Bar, note sheet, keys `H`, `N` and `Escape`, right-click on a highlight, tap on a highlight, Remove with Undo, overlap merge with Undo, merge cap and conflict refusals, annotation strings (en and it), e2e migration and a shared e2e helper, and the bible updates for §6.4 and §12 item 7.

**Out of scope.** Layout (Scroll) and the volume keys (need the paginator scroll mode and the Android shell). `Export quote` and the `E` key (Milestone E): the bar does not show it until then. Sync status in the reader toolbar (P5): not changed here, see OQ-08. Keyboard-only highlight start: a known gap (§6.4, owner decision 2026-12-18). Any change to the sync journal format, native commands or the book map layout. The older inline reader strings (`Delete`, `Personal note`) are not moved.

**Vision check.** Aligned with P1 (the bar is temporary and closes), P3 (notes are joined, never dropped; refusals protect data; D1 over a quiet page) and P2 (all offline). No non-goal is touched.

---

## 2. Functional Requirements

<!-- OWNER: sp-pm. No other agent modifies this section.
     Each requirement: one sentence, uniquely identified, testable (pass/fail).
     Priority column is the single authority — do not use RFC 2119 verbs
     (SHALL/SHOULD/MAY) in the requirement text. -->

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-01 | The floating "Highlight selection" button is removed from the reader and no control with that name renders. | Must |
| FR-02 | A non-empty text selection in the reader opens the annotation bar offering `Highlight` and `Add note`. | Must |
| FR-03 | A tap on an existing highlight opens the annotation bar offering `Edit note` (or `Add note` when the note is empty) and `Remove`, and never turns the page. | Must |
| FR-04 | A right-click on an existing highlight opens the same annotation bar. | Must |
| FR-05 | The bar sits below the selection on touch and above it on desktop, flips when there is no room, and never covers the selection. | Should |
| FR-06 | Every bar action is a 48 px icon target spaced 8 px apart, with an accessible name and, on desktop, a tooltip. | Must |
| FR-07 | `Highlight` draws the mark, clears the selection, closes the bar, returns focus to the text and shows no toast. | Must |
| FR-08 | `Add note` on a selection creates the highlight first and then opens the note sheet. | Must |
| FR-09 | `Edit note` on an existing highlight opens the note sheet with the current note prefilled. | Must |
| FR-10 | The `H` key highlights the active selection or highlight target. | Must |
| FR-11 | The `N` key highlights the active selection and opens the note sheet. | Must |
| FR-12 | The `Escape` key closes the bar and drops the selection without creating or changing a highlight. | Must |
| FR-13 | The bar does not offer `Export quote` and the `E` key does nothing, until the quote export of Milestone E exists. | Must |
| FR-14 | The note sheet is a compact bottom sheet in the section 6.3.1 pattern with a labelled textarea and a `Done` button, leaving the top bar and a strip of the page visible. | Must |
| FR-15 | The note is saved on every change, with changes made in quick succession coalesced into one save. | Must |
| FR-16 | `Done`, `Escape`, Back and a tap on the page each save the note and close the sheet, and none discards it. | Must |
| FR-17 | An empty or whitespace-only note leaves a plain highlight with no note. | Must |
| FR-18 | Closing the note sheet returns focus to the reader text. | Should |
| FR-19 | `Remove` closes the bar, hides the highlight and shows the `Highlight removed` toast with `Undo`. | Must |
| FR-20 | The removal is committed to storage only when the toast ends, is replaced by another removal or merge, or the book closes or the app quits. | Must |
| FR-21 | `Undo` restores the highlight with its note and its ID and creates no sync operation. | Must |
| FR-22 | The book map `Delete` and the bar `Remove` use one shared delete path with identical toast, commit and Undo behaviour. | Must |
| FR-23 | A selection that overlaps or touches an existing highlight merges with it into one highlight instead of creating a duplicate. | Must |
| FR-24 | A selection that lies inside an existing highlight, or has the same range as one, creates no new highlight and leaves the existing one unchanged. | Must |
| FR-25 | A selection that bridges several existing highlights merges all of them into one highlight. | Must |
| FR-26 | The merged highlight spans the union of the merged ranges and its quote text is the union text in document order. | Must |
| FR-27 | The merged note joins the non-empty notes in document order separated by a blank line. | Must |
| FR-28 | The earliest-created merged highlight keeps its ID, and ties on creation time are broken by the lowest ID. | Must |
| FR-29 | A merge shows the `Highlights merged` toast with `Undo`, and the merge is committed only on the same terms as a removal (FR-20). | Must |
| FR-30 | `Undo` of a merge restores every merged highlight with its ID, range and note, and creates no sync operation. | Must |
| FR-31 | A merge whose joined note or text would exceed 200000 characters, or whose range would exceed 8192 characters, is refused and leaves every highlight unchanged. | Must |
| FR-32 | A merge that includes a highlight in an unresolved annotation conflict is refused and leaves every highlight unchanged. | Must |
| FR-33 | A refused merge shows a notice stating that the highlights were not merged and why, and creates no highlight. | Must |
| FR-34 | A removal or merge started while another toast is pending commits the pending one first. | Must |
| FR-35 | All annotation bar, note sheet and toast strings come from a new annotation catalog in English and Italian, with the same keys in both. | Must |
| FR-36 | The bar and note sheet render in Paper, Night and E-ink using only bible tokens, with the E-ink 2 px solid strokes and instant inversion. | Should |
| FR-37 | Every e2e call site of the "Highlight selection" button is migrated to one shared helper in `e2e/support/`, and no literal "Highlight selection" remains in `e2e/`. | Must |
| FR-38 | Making a selection never turns a page, and a cancelled selection never moves the reading position. | Should |
| FR-39 | The bible sections 6.4 and 12 item 7 are updated to state the decisions made here (earliest ID kept, cap refusal, `Highlights merged` toast). | Should |

Priority key — **Must**: blocks acceptance. **Should**: included if it does not jeopardise the deadline. **Could**: deferred unless trivial.

---

## 3. Non-Functional Requirements

<!-- OWNER: sp-pm. No other agent modifies this section.
     Omit rows that do not apply — do not fill placeholder rows. -->

| ID | Category | Requirement | Metric |
|----|----------|-------------|--------|
| NFR-01 | Performance | The annotation bar appears after a selection or highlight tap. | <= 100 ms p95 from selectionchange or tap to bar visible, on the Chromium e2e profile |
| NFR-02 | Performance | Merge planning stays fast on a large book. | <= 50 ms for a book with 2000 highlights, measured in a Vitest unit test |
| NFR-03 | Usability | Touch targets and spacing of bar actions. | Each action >= 48 x 48 CSS px, gap = 8 px, 100% of bar actions |
| NFR-04 | Accessibility | Accessible names and focus. | 100% of bar actions and the textarea have an accessible name; focus ring visible; text contrast >= 4.5:1 in Paper, Night and E-ink |
| NFR-05 | Data safety | Merging never loses a note character. | 0 characters of any input note missing from the merged note across a property test of >= 200 random merges |
| NFR-06 | Data safety | Undo and pending removal create no sync operation. | 0 outbox rows staged between the action and the end of the toast |
| NFR-07 | Reliability | A pending removal or merge survives an app close. | 100% committed on close or quit; 0 pending removals lost in the e2e reload test |
| NFR-08 | Efficiency | Note saves per edit burst are coalesced. | <= 1 persisted save per 500 ms window of continuous typing, plus 1 flush on close |
| NFR-09 | Maintainability | No new native IPC command. | Command count unchanged at 49; 0 changes to `generate_handler!` |
| NFR-10 | Localization | Catalog parity. | 0 keys differing between en and it; the existing `strings.test.ts` checks pass |
| NFR-11 | Test migration | Removed control leaves no stale reference. | 0 occurrences of "Highlight selection" in `e2e/` and `src/` |
| NFR-12 | Maintainability | Highlight merge logic is a pure module with its own tests. | >= 95% branch coverage of `src/lib/highlight-merge.ts`; 0 Svelte, Tauri or SQLite imports |

---

## 4. Architecture Overview

<!-- OWNER: sp-architect. Do not modify sections 1, 2, 3, 7, 8. -->

Component names follow the canon (docs/canon/ui-design-bible.md): the bible calls the bar the **Selection bar** (§6.4) and the sheet the **note sheet** (§6.4, in the **Sheet** pattern of §6.3.1); notices are the **Toast** of §6.7; actions are **Icon buttons** (§5.1). The FRs say "annotation bar": it is the same component, built as `SelectionBar.svelte`.

### 4.0 Source checks the assessment left open

The reviewers could not run these checks. Each was made against the source on 2026-12-24 (HEAD `d6ca4ca`).

1. **Outbox staging of highlights.** No table holds highlights. They live inside the `reading_states.payload` JSON (`reading_store.rs:29` `highlights: Vec<Highlight>`). The triggers that stage the outbox are `sync_state_insert` and `sync_state_update` (`src-tauri/src/sync_schema.sql:36-50`, and again in `content_schema_v2.sql:81-93`). `sync_state_update` fires `AFTER UPDATE OF payload ... WHEN OLD.payload <> NEW.payload`. It runs DELETE then INSERT of one `kind='state'` row per book (`UNIQUE(kind, book_id)`), in the same transaction as the write. A highlight never has an outbox row of its own: `persistent.ts changesFor` (lines 150-170) diffs the snapshot against the journal at capture time.
   - **What a merge produces.** The commit runs one `persist()` of a state where the survivor is replaced and the absorbed highlights are gone. That stages **one** `state` outbox row for the book. Capture turns it into one `highlight` op for the survivor (new `cfi`, `text`, `offset`, `note`, same `id` and `createdAt`), one tombstone (`value: null`) per absorbed ID found in `doc.observed`, and unchanged ops for the other highlights. Capture does not emit unchanged highlights as new operations: they collapse against their observed heads, as on any state save.
   - An absorbed ID that was never synced is not in `doc.observed`, so it gets no tombstone. That is correct: it never existed remotely.
   - An Undo before commit calls no `persist()`. The payload is unchanged, so the trigger's `WHEN` clause stages nothing (NFR-06).
2. **foliate-js `epubcfi`.** `vendor/foliate-js/epubcfi.js` exports `parse`, `collapse`, `compare`, `fromRange` and `toRange`, but no union, intersection or adjacency function (`buildRange` is private).
   - `compare` orders two CFIs by collapsed start, then by collapsed end. It compares path indices, and character offsets only on the last step. So two boundaries at the same text position in adjacent text nodes, or at an element edge, compare as unequal (for example `/4/2/1:30` against `/4/2/3:0`). CFI strings can order highlights, but they cannot decide "touches".
   - `offset + text.length` from the stored `Highlight` is not usable either. `text` is trimmed (`engine.ts` `s.toString().trim()`), and `offset` is only the start.
   - **Decision.** The engine measures live DOM ranges and reports each as a **text span** `{start, end}` in characters of the section body's text (the same measure as today's `Selection.offset`, `prefix.toString().length`, with `end = start + range.toString().length` untrimmed). With spans, overlap, touch (`a.end === b.start`, across any node boundary) and containment are integer comparisons in a pure module. The engine builds the union range and its CFI with `view.getCFI(section, range)`, as it already does for a selection.
3. **Commit on close and quit.** Yes, and it already works for the single removal.
   - `stopReader()` calls `commitRemoval()` first, before `readerSession` is cleared (`App.svelte:1659`). `closeBook()` goes through `stopReader()`.
   - `window.addEventListener('pagehide', commitRemoval)` (673), and `visibilitychange` through `commitIfHidden` (672, 1811).
   - Also `turned` (1075), `exportNote` (1694) and `deleteHighlight` (1757).
   - The commit only **enqueues** a save (`persist()` → `readerSession.enqueueState`). If the process is killed before the IPC write lands, the save is lost, exactly like the reading-position save on `pagehide`. There is no Tauri `onCloseRequested` handler in `src/` or `src-tauri/src/`. That limit already exists and is not changed here. NFR-07 is checked by the e2e reload test, which exercises `pagehide`.
4. **Journal caps.** `validValue` (`journal.ts:118-120`) checks `text(v.cfi,8192)`, `text(v.text,200000)` and `text(v.note,200000)`, where `text = value.length <= limit` (`journal.ts:52`). That is the JavaScript string length in UTF-16 code units, not bytes or grapheme clusters, and the merge guard uses the same measure. The merge behaviour at the cap is defined in §5.1 (`finishMerge`): equal to the cap passes, one over is refused, and nothing is ever truncated.
5. **Bar geometry.** `Selection` (`engine.ts:99`) has no geometry, and `annotation(cfi: string)` (158) drops the `range` that foliate's `show-annotation` carries (`view.js:411`). The minimum engine change is:
   - add `rect: AnchorRect` to `Selection`;
   - widen `annotation` to take `{cfi, rect}`, with the rect taken from that `range`;
   - add a `contextmenu` listener in `bindDocument` that uses `overlayer.hitTest(e)` and emits the same event.
   
   Rects are in window coordinates. They are offset by the frame's `getBoundingClientRect()`, exactly as `tap()` already offsets the click.
6. **OQ-08 (sync status in the reader toolbar).** PR #67 already covers it. The top bar shows `chapter · readerSync` (`App.svelte:2132`). `readerSyncState` returns `Synced`, `Not synced yet`, `Syncing…` or `Sync off` (`src/lib/sync/sync-line.ts:52-56`, tested in `sync-line.test.ts:100-102`), and the sync cloud sits at the trailing edge (2133). That is bible §6.2 P5, so it stays out of scope with no gap.
7. **Toast duration.** The bible §6.7 toast lasts **6 s**, and the code uses `setTimeout(commitRemoval, 6000)` (`App.svelte:1814`). OQ-11 and the FR-19 acceptance row say 10 s. This design keeps **6 s**, the canon value and the current behaviour. See §5.4.

### 4.1 Components involved

| Component | New / Existing | Role in this feature |
|-----------|---------------|----------------------|
| `src/lib/highlight-merge.ts` (+ `.test.ts`) | New, pure | Owns the merge rule on text spans: closure of overlapping and touching highlights, containment, survivor choice, note join in document order, refusal for conflict and journal caps (FR-23 to FR-28, FR-31, FR-32). It imports only `model.ts` types: no Svelte, Tauri, SQLite or foliate (NFR-12). |
| `src/lib/annotation-pending.ts` (+ `.test.ts`) | New, pure | Owns the deferred change behind the Toast: the `PendingAnnotationChange` type (a removal or a merge), the highlights it shows and the highlights it commits (one function, so what is shown is exactly what is committed). It replaces the single `removal: Highlight \| null` slot (FR-20, FR-21, FR-29, FR-30). |
| `src/lib/selection-bar-placement.ts` (+ `.test.ts`) | New, pure | Owns the Selection bar placement: below on coarse pointers and above on fine ones, a flip when there is no room, a clamp to the viewport, never intersecting the anchor (FR-05). |
| `src/SelectionBar.svelte` | New | The canon **Selection bar** (§6.4): a `role="toolbar"` of Icon buttons, 48 px, 8 px apart (`space.2`), with accessible names and desktop tooltips from the annotation catalog. It only presents and reports actions. `onpointerdown` calls `preventDefault` so it never takes the selection. |
| `src/NoteSheet.svelte` | New | The canon **note sheet** (§6.4): a compact **Sheet** with a labelled textarea and `Done`. It owns the coalescing timer (500 ms, trailing) and exposes `flush()`. Done, Escape, Back, the close icon and a tap on the backdrop all save and close (FR-14 to FR-18). |
| `src/Sheet.svelte` | Existing, extended | Two optional props, both additive: `compact` (height fits the content, the §6.3.1 bottom placement kept) and `lightDismiss` (a click on the dialog's own backdrop closes it through the native `close` event). The Appearance and Export sheets do not change. |
| `src/Icon.svelte` (+ `Icon.test.ts`) | Existing, extended | Two names join the closed `IconName` union: `highlight` (page-serif *a* on a `page.highlight` tint with a solid underline, H2; E-ink underline only) and `note` (line quill over a dotted underline, Q1). `trash` already exists for Remove. |
| `src/lib/engine.ts` | Existing, extended | `Selection.rect`, the widened `annotation` event, a `contextmenu` hit-test, `measureSpans()`, `unionRange()`, `replaceMarks()`, and a fresh selection report after a relayout (§5.1). Its existing tap, `pressedOnSelection` and swipe logic is unchanged (FR-38). |
| `src/lib/strings.ts` (+ `strings.test.ts`) | Existing, extended | A new `AnnotationStrings` catalog, `ANNOTATION_CATALOG: Record<UiLanguage, AnnotationStrings>` and `annotationStrings`, in the style of `SETTINGS_CATALOG` (FR-35, NFR-10). |
| `src/App.svelte` | Existing, changed | The composition root keeps the orchestration explicit at the call site: the bar target, `pending` (replaces `removal`), `commitPending` / `undoPending` (replace `commitRemoval` / `undoRemoval` at every existing call site), `highlight(intent)`, `deleteHighlight` (shared with the book map, FR-22), `saveNote`, and the keys H, N and Escape in `key()` and `goBack()`. The `.selection` button and the `annotation → panel = 'highlights'` behaviour are removed (FR-01, FR-03). |
| `src/BookMap.svelte` | Existing, unchanged | Still calls `ondelete={deleteHighlight}` and `onnote={editNote}`. It receives `highlights={shownHighlights}`, now derived from `pending`, so a pending merge shows as one card. Its inline `Delete` and `Personal note` strings stay as they are (§1, out of scope). |
| `src/style.css` | Existing, changed | `.selection` is replaced by `.selection-bar` (chrome tokens only); a compact modifier for `.sheet`; the toast keeps `.removal-toast` (renamed `.annotation-toast`, as it now also carries the merge and refusal toasts). |
| `e2e/support/annotation.ts` | New | `highlightSelection(page)` and `selectionBar(page)`, pinned to `getByRole('toolbar', { name: 'Annotation' })` (FR-37). |
| `e2e/reader.spec.ts`, `reader-input.spec.ts`, `accessibility.spec.ts` | Existing, migrated | The 9 literal call sites (`rg -c`: reader 1, reader-input 6, accessibility 2) plus the `App.svelte` markup are rewritten to the helper (NFR-11). |
| `docs/canon/ui-design-bible.md` | Existing, edited | §6.4 (the earliest ID as decided, the cap and conflict refusals, the `Highlights merged` toast) and §12 item 7 (the bar, note sheet and merge as built) (FR-39). |
| Native layer (`src-tauri/`) | Unchanged | No command, schema, trigger or capability change (NFR-09: 49 commands). A merge is an ordinary state save. |
| `src/lib/sync/*` | Unchanged, consumed | `persistent.ts` capture and `journal.ts` `validValue` are read as contracts. `annotation-review.ts` `conflictedHighlights` supplies the conflict set through the existing `annotationConflicts` state (`App.svelte:473, 1128`). |

### 4.2 Component interactions

**Highlight (or `Add note`) on a selection, with the merge decision**

```mermaid
sequenceDiagram
    autonumber
    participant Doc as Section document
    participant Eng as engine.ts
    participant App as App.svelte
    participant Bar as SelectionBar.svelte
    participant HM as highlight-merge.ts
    participant AP as annotation-pending.ts
    participant RS as reader-session.ts

    Doc->>Eng: selectionchange
    Eng->>App: select(cfi, text, section, offset, rect)
    App->>Bar: show actions Highlight and Add note at rect
    Bar->>App: highlight (click, or the H key)
    App->>AP: visible = shownHighlights(reading, pending)
    App->>Eng: measureSpans(section, selection and same-section cfis)
    Eng-->>App: text spans (unresolved cfis absent)
    App->>HM: planHighlight(selection span, candidates, conflicts)
    alt create
        HM-->>App: create
        App->>Eng: add(new highlight)
        App->>RS: persist() then enqueueState(snapshot)
    else contained
        HM-->>App: contained(target)
        Note over App: no change and no toast. N or Add note opens the note sheet on target
    else merge
        HM-->>App: merge(members, survivorId, note)
        App->>App: commitPending() if a change is pending (FR-34)
        App->>Eng: unionRange(section, member cfis)
        Eng-->>App: cfi, text, offset of the union
        App->>HM: finishMerge(plan, union)
        alt within the journal caps
            HM-->>App: merged(before, after)
            App->>App: pending = merge, toast Highlights merged with Undo
            App->>Eng: replaceMarks(before, after)
            Note over App,RS: nothing persisted until the toast ends
        else over a cap
            HM-->>App: refused(reason)
            App->>App: toast Not merged with reason, nothing changes
        end
    else refused for a conflict or the note cap
        HM-->>App: refused(reason)
        App->>App: toast Not merged with reason, nothing changes
    end
    App->>Doc: selection.clear(), focus the reader surface
```

**The deferred change: commit, Undo and close**

```mermaid
sequenceDiagram
    autonumber
    participant User
    participant App as App.svelte
    participant AP as annotation-pending.ts
    participant Eng as engine.ts
    participant RS as reader-session.ts
    participant DB as SQLite triggers

    User->>App: Remove on the bar, or Delete in the book map
    App->>App: deleteHighlight(item): commitPending(), then pending = removal
    App->>Eng: remove(item)
    alt Undo before the toast ends
        User->>App: Undo
        App->>Eng: add(item), or replaceMarks(after, before) for a merge
        App->>App: pending = null and no persist
        Note over DB: payload unchanged so no outbox row (NFR-06)
    else toast ends, page turn, next removal or merge, export, hidden, pagehide or stopReader
        App->>AP: reading.highlights = committedHighlights(reading.highlights, pending)
        App->>RS: persist() then enqueueState(snapshot)
        RS->>DB: write reading_states.payload under the lease
        DB->>DB: sync_state_update stages one state row for the book
    end
```

### 4.3 Data flow

1. **Selection.** On each `selectionchange` the engine reports a `Selection` with its `rect` (the bounding box of `range.getClientRects()` in window coordinates). After a relayout (the existing `ResizeObserver` → `applyGeometry()`) it reports the current selection again, so the bar never points at a stale rect. `App.svelte` keeps `selection` as today. `SelectionBar` renders while `selection !== null`, or else while `barHighlight !== null` (a tapped or right-clicked highlight with its rect). Placement comes from `placeSelectionBar(anchor, barSize, viewport, pointer)`, with `pointer` read from `matchMedia('(pointer: coarse)')`.
2. **Highlight, H, Add note, N.** `highlight(intent: 'mark' | 'note')` in `App.svelte`:
   - (a) The existing restore rule (OQ-07): when a pending removal's `cfi` equals the selection's, Undo it. With `'note'`, also open the sheet on the restored highlight.
   - (b) Build candidates from `shownHighlights` (the visible set, pending applied) in `selection.section`, and get their spans with `engine.measureSpans`.
   - (c) `planHighlight`.
   - (d) Branch as in §4.2. A `merge` commits any other pending change first (FR-34), then plans again against `reading.highlights`, which now equals the visible set, so the second plan is the first one. The `pending` change is assigned **synchronously, before** awaiting `engine.replaceMarks` (as `deleteHighlight` does today), so a `stopReader` during the await still commits it.
   - (e) With `'note'`, open the note sheet on the survivor, the created highlight or the containing highlight.
3. **Pending change.** `pending: PendingAnnotationChange | null` replaces `removal`. `shownHighlights = shownHighlights(reading.highlights, pending)` feeds the book map and the merge candidates. `commitPending()` sets `reading.highlights = committedHighlights(reading.highlights, pending)`, clears `pending` and calls `persist()` once. `undoPending()` only restores the overlay and clears `pending`. The rule that keeps state consistent: **a change to a highlight held by a pending change commits that change first.** That covers Remove, a saved note edit and a new merge that includes the pending survivor. Undo is the only exception. Opening the note sheet does not commit; the first saved change does.
4. **Note.** `NoteSheet` edits a local draft and calls `onsave(note)` at most once per 500 ms (trailing edge, the newest text), plus once from `flush()` on close. `saveNote(id, note)` in `App.svelte` commits a pending change that holds `id`, normalizes a whitespace-only note to `''` (FR-17), replaces the highlight immutably in `reading.highlights` (no in-place mutation of a `$state` proxy) and calls `persist()`. `stopReader()` calls `noteSheet?.flush()` as its first line, before `commitPending()` and before `readerSession` is cleared. A second `pagehide` listener flushes the note before `commitPending` runs. The textarea has `maxlength="200000"`, the journal note cap, so no edit can make an op invalid.
5. **Persistence and sync.** Every path ends in the existing `persist()` → `ReaderSession.enqueueState` → leased native write → `sync_state_update` trigger (one `state` outbox row per book) → capture diff → ops (see §4.0 item 1). The reader lease keeps materialization off the open book, so `reading.highlights` cannot change underneath a pending change. No echo path is added.

---

## 5. API / Contracts / Data Model

<!-- OWNER: sp-architect. -->

There is no HTTP endpoint and no new IPC command. The contracts are TypeScript module interfaces and engine events. They are written contract-first: the shapes below are binding, and the code follows them.

### 5.1 New or changed API endpoints

**A. `src/lib/highlight-merge.ts` (new, pure)**

```ts
import type { Highlight } from './model';

/** Journal limits mirrored from sync/journal.ts validValue; measured as String.length (UTF-16 code units). */
export const HIGHLIGHT_LIMITS = { cfi: 8192, text: 200000, note: 200000 } as const;

/** A range measured on the live section document: characters of body text before its start, and before its end. start <= end. */
export interface TextSpan { start: number; end: number }

/** An existing highlight with its span in the selection's section. Highlights that cannot be resolved are not candidates. */
export interface MergeCandidate { highlight: Highlight; span: TextSpan }

export interface HighlightPlanInput {
  selection: TextSpan;
  /** Same section as the selection, pending change already applied (the visible set). */
  candidates: readonly MergeCandidate[];
  /** Highlight IDs with more than one current head (annotation-review conflictedHighlights, for this book). */
  conflicted: ReadonlySet<string>;
}

export type MergeRefusal = 'conflict' | 'note-too-long' | 'text-too-long' | 'range-too-long';

export type HighlightPlan =
  | { kind: 'create' }                                   // touches nothing: a new highlight
  | { kind: 'contained'; target: Highlight }             // inside or equal to exactly one highlight, which touches no other
  | { kind: 'merge';
      /** Every merged highlight, in document order (span.start, then span.end, then id). */
      members: readonly Highlight[];
      survivorId: string;                                // earliest Date.parse(createdAt); NaN sorts last; tie: lowest id (FR-28)
      note: string;                                      // non-blank member notes, document order, joined with '\n\n' (FR-27)
      /** The chapter of the range that starts first, the selection or a member. */
      chapter: string | null;                            // null: the selection starts first, so App uses selection.chapter
    }
  | { kind: 'refused'; reason: 'conflict' | 'note-too-long' };

/**
 * Decides what a highlight action on a selection does. Pure and total: no input throws.
 * Closure: starting from the selection, absorb every candidate whose span overlaps or
 * touches (a.start <= b.end && b.start <= a.end) the growing union, until none is left.
 * Ordering by start makes this one O(n log n) sweep (NFR-02).
 * The conflict check runs before the note cap, so a conflicted member always reports 'conflict'.
 */
export function planHighlight(input: HighlightPlanInput): HighlightPlan;

/** The union as the engine measured it. */
export interface UnionRange { cfi: string; text: string; offset: number }

export type MergeResult =
  | { kind: 'merged'; before: readonly Highlight[]; after: Highlight }
  | { kind: 'refused'; reason: 'text-too-long' | 'range-too-long' };

/**
 * Builds the survivor: id and createdAt from survivorId's member; cfi, text and offset from
 * union; section from the members; note and chapter from the plan. A value equal to its cap
 * passes; one over is refused, and nothing is ever truncated (FR-31).
 */
export function finishMerge(plan: Extract<HighlightPlan, { kind: 'merge' }>, union: UnionRange, selectionChapter: string): MergeResult;
```

Errors: none thrown. Refusals are values (`refused`), which the UI turns into a Toast (FR-33). The caller passes candidates and spans it has already validated (AGENTS: validate at the owning boundary, here the engine).

**B. `src/lib/annotation-pending.ts` (new, pure)**

```ts
import type { Highlight } from './model';

/** A change shown on the page but not yet saved: it waits for its Toast to end (bible §6.4, §6.7). */
export type PendingAnnotationChange =
  | { kind: 'removal'; removed: Highlight }
  | { kind: 'merge'; before: readonly Highlight[]; after: Highlight };   // before includes the survivor's old value

/** What the page and the book map show, and therefore what a commit saves. The survivor keeps its array position. */
export function shownHighlights(highlights: readonly Highlight[], pending: PendingAnnotationChange | null): Highlight[];
/** Same rule as shownHighlights; named for the commit so the call site says what it does. */
export const committedHighlights: typeof shownHighlights;
/** IDs a pending change holds: removal → [removed.id]; merge → every before id. */
export function heldIds(pending: PendingAnnotationChange | null): ReadonlySet<string>;
```

**C. `src/lib/selection-bar-placement.ts` (new, pure)**

```ts
/** A rectangle in window CSS pixels. */
export interface AnchorRect { top: number; left: number; bottom: number; right: number }
export interface BarPlacement { top: number; left: number; side: 'above' | 'below' }

/**
 * Coarse pointer: below the anchor (the OS selection menu is above). Fine pointer: above.
 * Flips when the preferred side lacks barHeight + space.2 (8 px) inside the viewport's safe area;
 * when neither side fits, the side with more room is used and the bar is clamped inside the
 * viewport. Horizontally centred on the anchor and clamped to the viewport. It never intersects
 * the anchor unless the anchor leaves no room on either side (EC-23).
 */
export function placeSelectionBar(anchor: AnchorRect, bar: { width: number; height: number },
  viewport: { width: number; height: number; insetTop: number; insetBottom: number },
  pointer: 'coarse' | 'fine'): BarPlacement;
```

**D. `src/lib/engine.ts` (changed)**

```ts
export interface Selection {
  cfi: string; text: string; section: number; chapter: string; offset: number; clear: () => void;
+ rect: AnchorRect;                 // bounding box of range.getClientRects(), window coordinates (added)
}
export interface AnnotationTarget { cfi: string; rect: AnchorRect }
export interface EngineEvents {
~ annotation: (target: AnnotationTarget) => void;   // was (cfi: string). Fired by a tap (foliate show-annotation)
                                                    // and by a right-click on a highlight (new contextmenu listener)
  ...unchanged
}
class ReaderEngine {
+ /** Spans of the given CFIs in a loaded section, measured on its live document. A CFI that is
+  *  not in that section, does not resolve or throws is left out of the map; nothing throws. */
+ measureSpans(section: number, cfis: readonly string[]): Map<string, TextSpan>;
+ /** The range from the earliest start to the latest end of the given CFIs (DOM compareBoundaryPoints),
+  *  as getCFI(section, range), range.toString().trim() and the prefix offset of its start.
+  *  Rejects when the section is not loaded or a CFI does not resolve (the caller reports it with fail()). */
+ unionRange(section: number, cfis: readonly string[]): UnionRange;
+ /** Removes the marks of before (by their cfi), awaits those deletions, then draws after.
+  *  It owns the ordering: foliate's deleteAnnotation is async and keyed by cfi, so a removal
+  *  that lands after a redraw of the same cfi would erase the new mark. */
+ replaceMarks(before: readonly Highlight[], after: readonly Highlight[]): Promise<void>;
  add(h: Highlight): void;          // unchanged
  remove(h: Highlight): Promise<void>;  // unchanged
}
```

- `contextmenu` listener in `bindDocument`: when `overlayer.hitTest(e)` returns a value, it calls `preventDefault()` and emits `annotation({cfi, rect})`. Otherwise it does nothing, so the browser's own menu stays on plain text and selections (FR-04).
- After `applyGeometry()` the engine re-runs its selection report: `select(selection)` with a fresh rect, or `select(null)`.
- The `pressedOnSelection`, `tap()` and swipe code is not edited.

**E. `src/SelectionBar.svelte` (new)**

```ts
type SelectionBarAction = 'highlight' | 'add-note' | 'edit-note' | 'remove';
props: {
  anchor: AnchorRect;
  actions: readonly SelectionBarAction[];     // selection: ['highlight','add-note']; highlight: [note ? 'edit-note' : 'add-note', 'remove']
  strings: AnnotationStrings;
  onaction: (action: SelectionBarAction) => void;
}
// DOM: <div role="toolbar" aria-label={strings.barLabel} aria-orientation="horizontal" class="selection-bar">
//        <button class="icon-button" aria-label=… title=… onpointerdown={preventDefault}> per action, in that order
```

No `export-quote` value exists in the union until Milestone E (FR-13). Tooltips use `title` only on a fine pointer.

**F. `src/NoteSheet.svelte` (new) and `src/Sheet.svelte` (extended)**

```ts
// NoteSheet
props: { note: string; strings: AnnotationStrings; onsave: (note: string) => void; onclose: () => void }
export function flush(): void;   // saves the draft now if it differs from the last save; idempotent
// Save timing: the first unsaved change schedules a save 500 ms later carrying the newest draft
// (trailing throttle), so continuous typing saves at most twice a second (NFR-08). Close, Done,
// Escape, Back, the close icon and a backdrop tap call flush() then onclose(). The timer is cleared
// in the component's teardown, after a final flush().

// Sheet (additive props; existing callers unchanged)
+ compact?: boolean       // default false: the height fits the content; the §6.3.1 bottom and side placement are kept
+ lightDismiss?: boolean  // default false: a click whose target is the <dialog> itself (its backdrop) calls dialog.close()
```

**G. `src/lib/strings.ts` (extended)**

```ts
export interface AnnotationStrings {
  barLabel: string;          // en 'Annotation'            it 'Annotazione'
  highlight: string;         // en 'Highlight'             it 'Evidenzia'
  addNote: string;           // en 'Add note'              it 'Aggiungi nota'
  editNote: string;          // en 'Edit note'             it 'Modifica nota'
  remove: string;            // en 'Remove'                it 'Rimuovi'
  noteTitle: string;         // en 'Note'                  it 'Nota'
  noteLabel: string;         // en 'Note'                  it 'Nota'
  done: string;              // en 'Done'                  it 'Fine'
  highlightRemoved: string;  // en 'Highlight removed'     it 'Evidenziazione rimossa'
  highlightsMerged: string;  // en 'Highlights merged'     it 'Evidenziazioni unite'
  undo: string;              // en 'Undo'                  it 'Annulla'
  notMerged: Record<MergeRefusal, string>;
  // en conflict 'Not merged: a highlight has versions to review.'  it 'Non unite: un’evidenziazione ha versioni da esaminare.'
  // en note-too-long 'Not merged: the combined note is too long.'  it 'Non unite: la nota combinata è troppo lunga.'
  // en text-too-long and range-too-long 'Not merged: the combined passage is too long.'  it 'Non unite: il passo combinato è troppo lungo.'
}
export const ANNOTATION_CATALOG: Record<UiLanguage, AnnotationStrings>;
export const annotationStrings: AnnotationStrings;   // ANNOTATION_CATALOG[UI_LANGUAGE]
```

The Italian strings are proposals for the copy review (OQ-01, OQ-04).

**H. `App.svelte` call-site contract (no export, recorded so the plan's tasks agree)**

| Function | Contract |
|---|---|
| `highlight(intent: 'mark' \| 'note')` | §4.3 step 2. Clears the selection and focuses `section.reader` in every branch, except when the note sheet opens. Shows no toast for `create` or `contained`. |
| `deleteHighlight(item)` | The one delete path (FR-22): `commitPending()`, then `pending = { kind: 'removal', removed: item }`, focus Undo, `await engine.remove(item)` under the `readerSession === session` guard. |
| `commitPending()` | The former `commitRemoval()` at all of its call sites (the toast timer, `turned`, `stopReader`, `exportNote`, `pagehide`, `visibilitychange`), now for both kinds. |
| `undoPending()` | The former `undoRemoval()`. A removal runs `engine.add(removed)`; a merge runs `engine.replaceMarks([after], before)`. No `persist()`. |
| `saveNote(id, note)` | §4.3 step 4. The book map's `editNote` stays as it is (a save per input) and is not routed through the sheet's coalescing. |
| `key()` / `goBack()` | `goBack` order: note sheet, bar (selection or highlight), export, panel, controls, close book. `key` runs before the page-turn mapping, only while a bar target exists, with no Ctrl, Meta or Alt, `!event.isComposing` and `!event.repeat`, and outside `input, textarea, select` (the existing guard): `h`/`H` is `highlight('mark')` (on a highlight target it just closes the bar), `n`/`N` is `highlight('note')` (on a highlight target it opens the sheet on it), `Escape` closes the bar and drops the selection. `e`/`E` is not handled (FR-13). |
| `toggle()` / `controlsOpen` | `controlsOpen` also returns true while a highlight target is open, so a tap on the page closes the bar. `toggle()` with an open bar only closes the bar. |

### 5.2 Data model changes

```
Table / Collection: reading_states.payload (ReadingState JSON, highlights[])
  (no field added, changed or removed; Highlight stays {id, cfi, section, chapter, offset, text, note, createdAt})

Journal: minima-journal-v2.json highlight operation
  (no field added, changed or removed; the wire schema in journal.ts:160 is unchanged; no version bump)

Native schema, triggers, outbox:  unchanged (sync_state_update already stages a merge, §4.0 item 1)

In-memory (App.svelte, not persisted):
- removal: Highlight | null                         (removed: internal state, no consumer outside App.svelte)
+ pending: PendingAnnotationChange | null           (added)
+ barHighlight: { highlight: Highlight; rect: AnchorRect } | null   (added)
~ activeAnnotation                                  (no longer set by a tap on a highlight; it stays for the book map's activeCfi)

Migration: none (reversible by revert)
Backfill:  no
Downtime:  none
```

Breaking changes: **1 internal**, `EngineEvents.annotation` (`~` `(cfi: string)` → `(target: AnnotationTarget)`). Its only consumer is `App.svelte:1082` and it changes in the same commit. `engine.test.ts` cases that construct `EngineEvents` or assert on `annotation` are updated with it. No persisted, wire or IPC contract changes.

### 5.3 Events / Messages (if applicable)

```
Event: select (changed payload)
Payload: Selection | null   (Selection gains rect: AnchorRect)
Producer: engine.ts bindDocument selectionchange, and after applyGeometry
Consumers: App.svelte (selection state, SelectionBar anchor)
Ordering: per section document, in DOM event order; the latest report replaces the previous one
Idempotency: not required; a repeated report re-renders the same bar

Event: annotation (changed payload)
Payload: { cfi: string; rect: AnchorRect }
Producer: engine.ts, from foliate show-annotation (a tap on a highlight) and from the new contextmenu hit-test
Consumers: App.svelte (barHighlight)
Ordering: none; the latest target replaces the previous one
Idempotency: not required; the same cfi opens the same bar. A cfi that matches no highlight in shownHighlights is ignored (a mark whose highlight is pending removal)
```

### 5.4 Resolved assumptions and items for sp-pm and sp-qa

§1 to §3, §7 and §8 are not edited by this pass. These are the decisions the architecture takes for the open questions, and the corrections the owners of those sections need to make:

- **OQ-02 [resolved by design]:** deferred like a removal. `reading.highlights` is not touched until commit; the page and the book map show `shownHighlights(reading.highlights, pending)`.
- **OQ-03:** kept as assumed: earliest `Date.parse(createdAt)`, an unparseable date sorts last, ties go to the lowest ID by string comparison. A date-only `createdAt` such as `"2026-12-08"` parses as UTC midnight.
- **OQ-04:** refused, nothing truncated. The cap check splits in two: the note cap is checked in `planHighlight` (before the union is built), and the text and CFI caps in `finishMerge` (they need the engine's union). Proposed copy is in §5.1 G.
- **OQ-05:** refused, with the `conflict` copy. The conflict set exists only in the Tauri shell (`annotationConflicts` is filled from the native journal), so in the browser preview it is always empty. FR-32 is therefore covered by the `highlight-merge.test.ts` unit tests, plus an e2e only where the mocked native layer already serves a journal with two heads.
- **OQ-06:** 500 ms, as a trailing throttle rather than a pure debounce, so a long typing burst is never unsaved for more than 500 ms. That still meets NFR-08 (at most one save per 500 ms window, plus one flush).
- **OQ-08 [resolved]:** covered by PR #67 (§4.0 item 6).
- **OQ-10 [resolved]:** `role="toolbar"`, named `Annotation` (`annotationStrings.barLabel`); the actions are buttons named by the catalog.
- **OQ-11 [correction needed]:** the bible §6.7 toast lasts **6 s** and the code uses 6000 ms (`App.svelte:1814`). The FR-19 acceptance row "ends after 10 s" and OQ-11 "10 s" contradict the canon. This design keeps 6 s. sp-qa should change the row to 6 s.
- **OQ-12:** kept. `Add note` and `N` on a merging selection make the merge pending (with its toast) and open the sheet on the survivor. The first saved note change commits the merge, which ends its Undo, because Undo would otherwise discard the typed note (P3). Closing the sheet unchanged leaves the Undo available.
- **FR-26 cross-section row [correction needed]:** the row "one in section 2 and one in section 3 … merged" cannot happen. A selection is a DOM range inside one section document (`getCFI(section, range)`), so it can only touch highlights of that section, and highlights of other sections are never candidates. sp-qa should replace the row with "highlights in different sections are never merged" (EC-07).
- **FR-24 against touch:** a selection inside A that also touches B merges A and B (EC-10). `contained` applies only when the closure holds exactly one highlight.
- **Icon-token tension (canon):** bible §5 `icon` asks for a visible label on every icon except the universal ones, while §6.4 says the bar has icon actions with accessible names and desktop tooltips. The more specific §6.4 is followed. <!-- CANON GAP: §5 icon token vs §6.4 visible labels on the Selection bar. -->
- **Canon gaps for §8**, for the orchestrator to append there (they are also marked in §6.1): the bar's surface and edge tokens; the compact note sheet at 600 px and wider; the merge and refusal toast copy; the bar placement when neither side has room; the note sheet title.
- **Spec gap, not a canon gap:** a plain new highlight (no merge) whose selection is over 200000 characters or whose CFI is over 8192 would already produce an invalid op today. FR-31 covers only merges. The same `HIGHLIGHT_LIMITS` guard could refuse it with the `text-too-long` copy. That needs an FR from sp-pm and is not designed in here (EC-17).

---

## 6. Edge Cases, Spec Impact & Help Impact

<!-- OWNER: sp-architect for all three subsections (§6.1, §6.2, §6.3).
     sp-qa MUST cover §6.1 with tests in §7.1/§7.2 but MUST NOT modify §6.2 or §6.3.
     §6.2 is conditional — see spec-impact-trigger.md for inclusion rules.
     §6.3 is conditional — see help-impact-trigger.md for inclusion rules. -->

### 6.1 Edge Cases

UI states are named after the canon components, in the form *Component/state*: `SelectionBar/selection` (Highlight, Add note), `SelectionBar/highlight-plain` (Add note, Remove), `SelectionBar/highlight-noted` (Edit note, Remove), `SelectionBar/hidden`, `NoteSheet/open`, `NoteSheet/closed`, `Toast/removed`, `Toast/merged`, `Toast/not-merged`, and for each Icon button the canon interaction states `chrome.focus`, `chrome.pressed` (E-ink: inverted) and `chrome.disabled` (not used by the bar).

| ID | Scenario | Expected behaviour |
|----|----------|-------------------|
| EC-01 | **Empty state:** a selection that is collapsed, empty or only whitespace | The engine emits `select(null)`, as today: `SelectionBar/hidden`, nothing is created. |
| EC-02 | **Empty state:** the book has no highlights; the first selection is highlighted | `planHighlight` returns `create` with no candidates: one highlight, no toast. |
| EC-03 | **Empty note:** the note sheet is opened from `Add note` and closed with nothing typed, or with only spaces and newlines | `flush()` saves nothing if the draft equals the last save. Otherwise `saveNote` stores `''`: a plain highlight stays (FR-17). |
| EC-04 | A stored highlight's CFI does not resolve in the loaded document (a legacy or foreign CFI) | `measureSpans` leaves it out, so it is never a merge candidate and is never changed. A new selection over it is created as usual. Its mark, if any, is drawn as before. |
| EC-05 | `unionRange` rejects (a member stops resolving between measure and union) | `fail(e)` under the session guard. `pending` is not set, `reading.highlights` is untouched, and the selection stays so the reader can try again. |
| EC-06 | `replaceMarks` rejects after a merge or an Undo | `fail(e)` under the session guard. The `pending` change is kept, because state, not the overlay, is authoritative. The commit still saves the merged state, and the next redraw (`create-overlay`) draws from `annotations`. |
| EC-07 | Highlights in other sections than the selection | They are never candidates: a selection lives in one section document. No cross-section merge exists (§5.4, FR-26 row correction). |
| EC-08 | A selection ends exactly where a highlight starts, the boundary falling between two text nodes or at an element edge (`<em>`) | The spans are equal at the boundary (`a.end === b.start`), so they merge (FR-23). CFI string equality would have missed this (§4.0 item 2). |
| EC-09 | One character, including a single space, separates the selection from a highlight | The spans differ by 1: no merge, two highlights. |
| EC-10 | The selection is inside highlight A and also touches or overlaps highlight B | The closure holds A and B, so they merge into one highlight spanning A to B. `contained` applies only when the closure is exactly {A}. |
| EC-11 | The selection equals a highlight's range, or lies inside it, and touches nothing else | `contained`: nothing changes, no toast, the selection is cleared. With `N` or `Add note` the note sheet opens on that highlight. |
| EC-12 | The selection overlaps one highlight only and extends past it | A one-member merge: the highlight grows to the union, keeps its ID and note, and the `Toast/merged` toast offers Undo, which restores the original range. |
| EC-13 | A selection made backwards (focus before anchor) | The DOM `Range` is always ordered start to end, so the spans and the union are identical to the forward selection. |
| EC-14 | Notes at the cap: joined length exactly 200000, then 200001 (UTF-16 code units, counting the `'\n\n'` separators) | 200000 merges. 200001 is refused with `note-too-long` before the union is built: every highlight unchanged, `Toast/not-merged`. |
| EC-15 | Union text over 200000, or union CFI over 8192 | `finishMerge` refuses with `text-too-long` or `range-too-long`. Nothing is pending, nothing changes, `Toast/not-merged`. |
| EC-16 | A merge member is in `annotationConflicts[bookId]` | Refused with `conflict`, even when the note cap would also fail (the conflict check comes first). No highlight is created for the selection, and the conflict set is unchanged. |
| EC-17 | A plain new highlight over the caps (no merge) | Unchanged from today: created. This is a known spec gap, recorded in §5.4 for sp-pm, and not designed here. |
| EC-18 | Survivor choice with `createdAt` date-only (`"2026-12-08"`), equal, or unparseable | Date-only parses as UTC midnight. Equal values go to the lowest ID. Unparseable values sort after every parseable one. |
| EC-19 | Notes on several members; a member's note is only whitespace | Only non-blank notes are joined, in document order, with `'\n\n'`, and each is kept verbatim (no trimming inside it, NFR-05). With no non-blank notes the merged note is `''`. |
| EC-20 | **Concurrency:** a removal toast is showing and a second highlight is removed, from the bar or the book map | `deleteHighlight` commits the first (one `persist()`), then makes the second pending: one toast, for the second (FR-34). |
| EC-21 | **Concurrency:** a removal or merge is pending and a new selection merges | `commitPending()` first, then the plan is run again on the committed list, then the new merge becomes pending (FR-34). A selection that only creates or is contained does not commit the pending change. |
| EC-22 | **Concurrency:** a merge is pending and the reader taps its survivor and chooses Remove, or saves a note on it | The rule "a change to a held highlight commits its pending change first" applies: the merge commits, then the removal or note save follows. Opening the sheet alone commits nothing. |
| EC-23 | **Concurrency:** the book closes, the app is hidden or `pagehide` fires while a change is pending or the note sheet is open | Order: `noteSheet.flush()`, then `commitPending()`, then `readerSession` is cleared, all inside `stopReader()` (or the two `pagehide` listeners). The saves are enqueued before the lease is released (`ReaderSession.close` drains). A process killed before the IPC write lands loses it, as for position saves today (§4.0 item 3). |
| EC-24 | **Concurrency:** `stopReader` runs while `await engine.replaceMarks` or `await engine.remove` is in flight | `pending` was assigned before the await, so `stopReader` commits it. The stale continuation is dropped by the `readerSession === session` guard and never writes into the next session. |
| EC-25 | **Concurrency:** a manual sync runs while the reader is open with a change pending | Materialization is kept off the leased book, so `reading.highlights` cannot change underneath it. Capture sees only committed snapshots: the pre-merge state until commit. A refreshed `annotationConflicts` does not re-check a pending merge. If another device edits a member concurrently, `annotation-review` preserves both heads (P3). |
| EC-26 | **Concurrency:** the note is typed fast (10 characters in 1 s), then the sheet closes | At most 2 saves from the throttle plus 1 from `flush()` (FR-15 at most 3). The final saved note is the full text. The saves are serialized in capture order by `ReaderSession.pending`. |
| EC-27 | **Error state:** a commit's save fails (IPC or storage) | Existing path: `SaveStatus` `failed` banner with Retry (`ReaderNotices`), and `retry()` resubmits the newest snapshot, which contains the committed merge. Undo is no longer offered because the toast has ended. |
| EC-28 | Two taps on `Highlight`, or `H` held down (key repeat) | The first clears the selection, so the second has no target: nothing happens. `event.repeat` is ignored. |
| EC-29 | `H`, `N` or `E` typed in the note textarea, or during IME composition | The `input, textarea, select` guard and the `isComposing` check leave the keys to the field. `E` never acts (FR-13). |
| EC-30 | Right-click on plain text or on a selection | No `preventDefault`: the OS or browser menu appears, and no bar opens (FR-04). |
| EC-31 | Overlapping legacy or synced highlights, tapped where they overlap | foliate `hitTest` returns only the most recently drawn one, and the bar targets it. A later selection over both merges them. |
| EC-32 | The selection fills the viewport, so the bar fits on neither side | `placeSelectionBar` uses the side with more room and clamps the bar inside the viewport. This is the only case where it may lie over the selection. <!-- CANON GAP: §6.4 does not say where the bar goes when neither side has room. --> |
| EC-33 | Rotation or window resize while the bar is open | For a selection, the engine reports it again with a fresh rect after `applyGeometry()`. For a highlight target, the bar closes (`barHighlight = null`). |
| EC-34 | A page turn (tap zone, swipe, key) while the bar or a toast is open | `turned` commits the pending change (existing) and clears `barHighlight`. The paginator drops the selection, which reports `select(null)`. |
| EC-35 | A tap on a mark whose highlight is pending removal (the overlay already removed it, but a late `show-annotation` arrives) | The cfi matches nothing in `shownHighlights`: ignored. |
| EC-36 | `NoteSheet/open` on a phone (390 x 844) and at 600 px or wider | Below 600 px: a compact bottom Sheet (§6.3.1) with the top bar and a strip of the page visible. At 600 px and wider: the §6.3.1 side sheet, `panel.width`, compact height. <!-- CANON GAP: §6.4 says "compact bottom sheet" but §6.3.1 switches to a side sheet at 600 px; the side sheet is assumed. --> |
| EC-37 | A backdrop tap on the note sheet lands on a page-turn zone | The page is `inert` under the modal `<dialog>`, so the click reaches the dialog: the sheet saves and closes, and the page does not turn (FR-16). |
| EC-38 | `SelectionBar` surface in Paper, Night and E-ink | `chrome.surface`, a 1 px `chrome.overlay-edge` (E-ink 1.5 px black), `radius.overlay` 16 px card corners, no shadow, `chrome.focus` ring, `chrome.pressed` (E-ink inverted instantly, `motion.controls` 0). Bar icons use the E-ink 2 px solid strokes of §6.4. <!-- CANON GAP: §6.4 gives no surface, edge or radius token for the Selection bar; the Toast card values of §6.7 are assumed. --> |
| EC-39 | Toast copy for a merge and for a refusal | `Toast/merged` reads `Highlights merged` with `Undo`. `Toast/not-merged` reads the `notMerged[reason]` line with no action. A refusal commits any pending change first (it replaces the one toast slot; bible §6.7 "one line at the top"). Both last 6 s, wait while hovered or focused, and end on a page turn. <!-- CANON GAP: §6.4/§6.7 name no copy for the merge or refusal toasts (OQ-01, OQ-04). --> |
| EC-40 | Reduced motion and E-ink | The bar and sheet appear in one frame (`motion.controls` and `motion.toast` are 0). Nothing animates on the page. |
| EC-41 | Performance: a book with 2000 highlights, 300 of them in the current section | `measureSpans` measures only the same-section candidates. `planHighlight` is one sort and one sweep, checked by a Vitest timing test at 2000 candidates (NFR-02, at most 50 ms). |

### 6.2 Spec Impact

none: canon not bootstrapped. `docs/canon/spec/` does not exist (checked 2026-12-24), so there is no slice to anchor a `spec-deltas` entry to, and `validate-spec-deltas.py` has nothing to validate (NOT VALIDATED). The bible's open point §13 item 7 (OQ-24) records the same gap.

The trigger does fire: user-visible behaviour, declared limits and an engine contract change. When the spec canon is bootstrapped, these claims belong in a reader or annotations slice:

1. **Selection bar (replaces the floating button).** A selection opens a bar with `Highlight` and `Add note`. A tap or right-click on a highlight opens it with `Edit note` or `Add note`, and `Remove`. The keys `H`, `N` and `Escape` act while a selection or highlight is active. `Export quote` and `E` are not offered yet.
2. **Note sheet.** A compact sheet with a textarea and `Done`. The note is saved as it is typed, at most twice a second. Every way of closing saves. An empty note leaves a plain highlight. A note is limited to 200000 characters.
3. **Remove with Undo.** `Highlight removed` toast with `Undo` for 6 s. The removal is saved when the toast ends, on a page turn, on the next removal or merge, on export, or when the book closes or the app is hidden or quits. Undo restores the ID and note with no sync operation. The book map `Delete` behaves the same.
4. **Overlap merge.** A selection that overlaps or touches highlights (no character between them) merges them into one. The earliest-created highlight keeps its ID. Notes are joined in document order with a blank line. The `Highlights merged` toast offers Undo, which restores every merged highlight. Highlights in different sections never merge.
5. **Declared limits.** A merge is refused, and nothing changes, when the joined note or text would exceed 200000 characters, when the merged range's CFI would exceed 8192 characters, or when a merged highlight has an unresolved annotation conflict.
6. **No change** to the journal format (v2), the sync disclosure (v4), native commands (49) or any provider.

### 6.3 Help Impact

none: the repository has no user-facing help system. There is no `docs/help/`, and `AGENTS.md` declares no `help-root`. No existing help, onboarding, FAQ or release-notes page describes the floating button, removal or notes, so no page goes stale.

---

## 7. Test Strategy

<!-- Section 7.3 is initially written by sp-pm.
     Sections 7.1 and 7.2 are written by sp-qa.
     sp-qa enriches 7.3 but does not remove existing tests. -->

### 7.1 Unit tests

<!-- OWNER: sp-qa. Which units need new tests? What behaviour must be covered? -->

**Execution note.** Run the suites one at a time, never in parallel: parallel runs make the Rust `the_wall_time_budget_*` test and the Vitest `annotation-review` test flaky. Order: `npx vitest run <path>` for the files below, then `npm run check`, then `npm run test:tooling`, then `npm run test:e2e` (Chromium, then WebKit). Use `npx vitest run <path>`, not `npm test -- <path>`, which still runs the whole suite. Vitest runs in a Node environment with no DOM (no jsdom), so every unit below is a pure function or an engine class driven through the fake `view` and `vi.stubGlobal('document', ...)` style already used in `src/lib/engine.test.ts`. Svelte components and real DOM ranges are tested in §7.2 through Playwright. Rust is unchanged by this spec, so no Rust test is added.

**`src/lib/highlight-merge.test.ts` (new) — `planHighlight`.** Spans are plain integers, so every case is a table row with literal `{start,end}` values. Highlights are built with a small `hl(id, createdAt, note)` factory.

- [ ] `planHighlight` create — no candidates returns `{kind:'create'}` (EC-02); one candidate separated from the selection by a gap of 1 (`sel 10..20`, candidate `21..30` and `0..9`) returns `create` (EC-09, FR-23 negative).
- [ ] `planHighlight` overlap and touch — candidate `0..12` against selection `10..20` (overlap), candidate `0..10` (touch at the start) and candidate `20..30` (touch at the end) each return `merge` with that one member; a zero-length overlap is not special-cased (FR-23).
- [ ] `planHighlight` containment — selection strictly inside one candidate returns `contained` with that highlight; selection equal to the candidate range returns `contained`; a selection inside A that also touches B returns `merge` of A and B, never `contained` (FR-24, EC-10, EC-11).
- [ ] `planHighlight` closure and chain — selection `10..12` with A `0..10`, B `12..20`, C `20..25` absorbs C through B (C touches the growing union only): `members` = A, B, C; a candidate `26..30` stays out; candidates that already overlap each other (`0..10` and `8..15`) are both absorbed by a selection touching either; the result does not depend on the order of `candidates` (FR-25).
- [ ] `planHighlight` document order — `members` sorted by `span.start`, then `span.end`, then `id`, whatever the input order and whatever the creation order (FR-27, FR-28).
- [ ] `planHighlight` survivor — earliest `Date.parse(createdAt)` wins even when it is later in the document; equal timestamps go to the lowest ID by string comparison (`'a1'` before `'a2'`, `'B'` before `'a'`); a date-only `'2026-12-08'` equals `'2026-12-08T00:00:00.000Z'`; an unparseable `createdAt` sorts after every parseable one; when all are unparseable the lowest ID wins; a one-member merge keeps that member's ID (FR-28, EC-12, EC-18).
- [ ] `planHighlight` note join — notes of members in document order joined with `'\n\n'`; an empty or whitespace-only note is skipped (no leading, trailing or doubled blank line); a note keeps its own internal newlines and surrounding spaces verbatim; no non-blank note gives `''`; a single non-blank note is returned unchanged (FR-27, EC-19).
- [ ] `planHighlight` chapter — when the selection starts first `chapter` is `null`; when a member starts first `chapter` is that member's chapter; when they start at the same offset the member's chapter is used.
- [ ] `planHighlight` conflicts — a member whose ID is in `conflicted` returns `refused/conflict` and no `members` field; a conflicted highlight that is not in the closure (gap of 1) does not refuse; a conflicted highlight absorbed only through the chain refuses; a conflicted member whose merged note would also exceed the cap reports `conflict`, not `note-too-long` (FR-32, EC-16).
- [ ] `planHighlight` note cap — joined note of exactly 200000 UTF-16 code units (counting each `'\n\n'` as 2) returns `merge`; 200001 returns `refused/note-too-long`; a note of astral characters (surrogate pairs) counts 2 per character; the cap is on the join, so two notes of 100000 each joined with the separator (200002) are refused (FR-31, EC-14).
- [ ] `planHighlight` totality and purity — zero-width selection, empty `conflicted`, 0-length candidate spans and very large offsets never throw; frozen (`Object.freeze`) inputs are not mutated; the returned `members` array is a new array.
- [ ] `planHighlight` note preservation property — a seeded pseudo-random generator (fixed seed, printed on failure) builds at least 200 random merges of 2 to 6 highlights with random notes (including empty, whitespace-only, multi-line and emoji); for each, every non-blank input note appears verbatim in the merged note, in document order, and no character of any input note is missing (NFR-05).
- [ ] `planHighlight` performance — 2000 candidates (300 in a chain around the selection, the rest far away) plan in at most 50 ms (NFR-02, EC-41). Run in isolation: a loaded machine makes timing tests flaky.

**`src/lib/highlight-merge.test.ts` — `finishMerge`.**

- [ ] `finishMerge` success — returns `merged` with `after.id` and `after.createdAt` of the survivor, `cfi`, `text` and `offset` from the union, `section` from the members, `note` and `chapter` from the plan, and `chapter` equal to `selectionChapter` when the plan chapter is `null`; `before` holds every member in document order, including the survivor's old value (FR-26, FR-30).
- [ ] `finishMerge` caps — `text` of exactly 200000 passes and 200001 returns `refused/text-too-long`; `cfi` of exactly 8192 passes and 8193 returns `refused/range-too-long`; nothing is truncated (the refused value carries no highlight) (FR-31, EC-15).
- [ ] `finishMerge` cap precedence — when both `text` and `cfi` exceed, the result is a refusal with a stable reason (pins the order, see OQ-16); a refusal never mutates `plan`.
- [ ] `HIGHLIGHT_LIMITS` contract mirror — a test imports `HIGHLIGHT_LIMITS` and `src/lib/sync/journal.ts` `validValue` (or the exported wrapper that applies it) and asserts that a highlight value at each limit is accepted and one unit over is rejected for `cfi`, `text` and `note`, so the two constants cannot drift apart (FR-31, risk in §1).
- [ ] module boundary — a file-reading test asserts that `highlight-merge.ts`, `annotation-pending.ts` and `selection-bar-placement.ts` import only `./model` (types) and no `svelte`, `@tauri-apps`, `foliate` or SQLite module (NFR-12).
- [ ] branch coverage — if a coverage provider is available, `vitest run --coverage src/lib/highlight-merge.test.ts` reports at least 95% branches for `highlight-merge.ts`; if no provider is installed the result is reported as unmeasured, never as passed (NFR-12, OQ-19).

**`src/lib/annotation-pending.test.ts` (new).**

- [ ] `shownHighlights` with `null` — returns the same highlights in the same order; the result is a new array (FR-20).
- [ ] `shownHighlights` removal — the removed ID is absent and the others keep their order; a removed ID that is not in the list returns the list unchanged and does not throw (a highlight already gone after a sync) (FR-19, EC-35).
- [ ] `shownHighlights` merge — the survivor's slot is replaced by `after` at its original array position, every other `before` ID is absent, unrelated highlights keep their order; a `before` ID not in the list is ignored; the survivor is never duplicated; no input is mutated (FR-29, FR-30).
- [ ] `committedHighlights` equals `shownHighlights` — for `null`, a removal and a merge the two return deeply equal results, so what is shown is what is committed (FR-20, FR-29).
- [ ] `heldIds` — `null` gives an empty set; removal gives `{removed.id}`; a merge of three gives all three `before` IDs including the survivor's (the rule "a change to a held highlight commits first", EC-22).
- [ ] Undo equivalence — for a merge, `shownHighlights(list, pending)` replaced by `list` is the identity: applying no commit leaves the original list untouched, which is why Undo stages no operation (FR-21, FR-30, NFR-06).

**`src/lib/selection-bar-placement.test.ts` (new) — `placeSelectionBar`.** Viewport `390x844` and `1280x800`, bar `{width:232, height:64}` (two 48 px actions and 8 px gaps plus padding), insets 0 unless stated.

- [ ] coarse pointer — placed below the anchor with `side:'below'` and a gap of 8 px (`space.2`) between anchor bottom and bar top (FR-05).
- [ ] fine pointer — placed above with `side:'above'` and a gap of 8 px (FR-05).
- [ ] flip — fine pointer with an anchor at `top:20` flips to below; coarse pointer with an anchor ending 20 px from the bottom flips to above; the flipped bar never intersects the anchor (FR-05, EC-23).
- [ ] safe-area insets — with `insetTop:47, insetBottom:34` the bar stays inside the inset-reduced viewport on both sides.
- [ ] neither side fits — an anchor filling the viewport uses the side with more room and clamps the bar inside the viewport; this is the only case where the result may intersect the anchor (EC-32).
- [ ] horizontal — centred on the anchor; anchor at the far left or right edge clamps `left` to `0` and `viewport.width - bar.width`; a bar wider than the viewport clamps to `left:0` without a negative value.
- [ ] degenerate anchors — a zero-size anchor, an anchor outside the viewport and an anchor spanning several lines (tall) all return finite numbers and never throw; the result is the same for the same input (pure).

**`src/lib/strings.test.ts` (extended) — `ANNOTATION_CATALOG`.**

- [ ] key parity — `keyDifference` of the en and it annotation catalogs is empty, including the four keys of `notMerged` (`conflict`, `note-too-long`, `text-too-long`, `range-too-long`) (FR-35, NFR-10).
- [ ] no markup or draft markers — no value contains `<`, `>`, `TODO` or an empty string.
- [ ] verbatim English — `Highlight`, `Add note`, `Edit note`, `Remove`, `Highlight removed`, `Highlights merged`, `Undo`, `Done` and `Annotation` equal the bible wording exactly; `annotationStrings` equals `ANNOTATION_CATALOG.en` while `UI_LANGUAGE` is `'en'` (strings.test.ts:502).
- [ ] distinct Italian — every Italian value is non-empty and differs from its English value, except those that legitimately match (list them in the test).
- [ ] the three accessible-name keys (`highlight`, `addNote`, `remove`) are pairwise different, so two bar actions never share a name (NFR-04).

**`src/Icon.test.ts` (extended).**

- [ ] `highlight` and `note` are members of `IconName` and render an `<svg>` with `aria-hidden`, a `currentColor` stroke and no hard-coded colour; `trash` still renders (FR-02, FR-36). E-ink variants use the 2 px solid stroke of §8.2 (checked in §7.2).
- [ ] an unknown icon name fails the type check (`npm run check`), not at run time.

**`src/lib/engine.test.ts` (extended) — `ReaderEngine` with the fake view.** DOM geometry is faked: a `contents` object with a fake `doc` exposing `addEventListener`, `getSelection`, and ranges built from small stubs. Real-range measurement is §7.2.

- [ ] `annotation` event payload — a `show-annotation` event from the view calls `events.annotation` with `{cfi, rect}` (not a bare string) and a rect with finite `top, left, bottom, right` (FR-03).
- [ ] `contextmenu` on a mark — when `overlayer.hitTest(e)` returns a value the listener calls `preventDefault()` once and emits `annotation({cfi, rect})` (FR-04, EC-31).
- [ ] `contextmenu` on plain text — when `hitTest` returns `null` the listener neither calls `preventDefault()` nor emits `annotation` (FR-04 negative, EC-30).
- [ ] `select` payload — a settled selection emits `select` with `rect` built from `getClientRects()` (bounding box of all rects); a collapsed, empty or whitespace-only selection emits `select(null)` (FR-02, EC-01).
- [ ] relayout re-report — after `applyGeometry()` (resize observer) the current selection is reported again with a fresh rect, or `select(null)` when it is gone (EC-33).
- [ ] `measureSpans` — a CFI that does not resolve, belongs to another section, or whose resolver throws is absent from the returned map and nothing throws; resolved CFIs return `{start, end}` with `start <= end` (EC-04, EC-07).
- [ ] `unionRange` — rejects with an `Error` when the section is not loaded or a CFI does not resolve; with two resolvable CFIs given in reverse order returns the same value as in forward order (EC-05, EC-13).
- [ ] `replaceMarks` ordering — with a fake overlayer whose `deleteAnnotation` resolves after a delay, `after` marks are drawn only once every `before` deletion has resolved, even when `after[0].cfi === before[0].cfi` (the case that would erase the new mark); a rejecting deletion makes `replaceMarks` reject (EC-06).
- [ ] unchanged behaviour — the existing `pressedOnSelection`, tap-zone and swipe tests still pass untouched, and a drag selection near a page edge emits no `turned` event (FR-38).
- [ ] existing construction sites — every `EngineEvents` literal in `engine.test.ts` (lines 480, 568, 636, 677, 842, 884) uses the new `annotation` signature, so `npm run check` is green (§5.2 breaking change).

**`src/lib/sync/persistent.test.ts` (extended) — capture of a merge.** Uses the real `changesFor` with in-memory journal fixtures; no native layer.

- [ ] merge capture — a state where highlight `A` (observed) is replaced by the survivor with a new `cfi`, `text`, `offset` and `note` (same `id` and `createdAt`) and absorbed `B` and `C` are gone produces exactly one `highlight` operation for `A` and one tombstone (`value: null`) each for `B` and `C`, and no operation for unchanged highlights (§4.0 item 1, FR-28).
- [ ] unsynced absorbed highlight — an absorbed ID that is not in `doc.observed` produces no tombstone (§4.0 item 1).
- [ ] undo before commit — the pre-merge state against the same journal produces no operation: capture of the unchanged state is empty (FR-21, FR-30, NFR-06).
- [ ] at-cap merged highlight — a survivor with `note` of 200000, `text` of 200000 and `cfi` of 8192 characters yields a valid operation (passes `validValue`); the over-cap equivalents are the ones `finishMerge` and `planHighlight` must refuse before they reach capture (FR-31).

**`src/lib/sync/annotation-review.test.ts` (extended) — conflicts feed the planner.**

- [ ] a book with a highlight having two current heads: `conflictedHighlights` output, passed as `conflicted` to `planHighlight` with an overlapping selection, yields `refused/conflict`; after the conflict is resolved (single head) the same selection yields `merge` (FR-32, OQ-05). Run this file in isolation: it is one of the known flaky tests under parallel load.

**`src/lib/reader-session.test.ts` (extended, if the file exists; otherwise the closest `ReaderSession` test).**

- [ ] closing the session drains queued saves: two `enqueueState` calls (a note save then a pending-change commit) are written in capture order and the lease is released only after both settle (EC-23, EC-26).
- [ ] a late `enqueueState` after close is rejected or dropped and never writes into a new session (EC-24).

**Security-relevant checks (security-baseline: input validation, safe errors).** The surfaces are the journal caps and untrusted CFIs/notes from sync.

- [ ] note text and quote text render as text, never as markup — a note containing `<img src=x onerror=...>` merged with another note reaches `after.note` verbatim and the e2e in §7.2 shows it as literal text in the sheet and book map.
- [ ] `measureSpans` and `unionRange` treat a malformed or hostile CFI (empty string, 10000-character string, unbalanced parentheses) as unresolved: no throw from `measureSpans`, a rejection from `unionRange` that does not echo the CFI in the message shown to the user (the refusal copy is the fixed catalog string).
- [ ] refusal copy is fixed — the four `notMerged` strings contain no placeholder, path, ID or note content (error message safety).

### 7.2 Integration tests

<!-- OWNER: sp-qa. -->

**Scope and harness.** Playwright runs only the browser preview (IndexedDB) with a mocked native layer, in Chromium and WebKit. It cannot show Rust behaviour, the real SQLite triggers or an outbox. Where this section says "no sync operation", the verifiable proxy is: no save call reaches storage between the action and the end of the toast (a counter on the IndexedDB write in the preview, or on the mocked native save command in the Tauri-mock specs), plus the capture tests of §7.1. Rust is unchanged (NFR-09), so the trigger behaviour is relied on from the existing native tests and the §4.0 source reading, not re-tested. Run one suite at a time: `npx playwright test e2e/annotation-bar.spec.ts --project=chromium`, then WebKit, then the migrated specs; never in parallel with `vitest` or `cargo test`. Playwright builds the app and serves it on port 4173, which must be free.

**Shared helpers (new, `e2e/support/annotation.ts`; FR-37, NFR-11).**

- [ ] `highlightSelection(page)` — clicks the `Highlight` button inside `getByRole('toolbar', { name: 'Annotation' })` and resolves when the bar is gone; it fails with a clear message when the bar never appears (so a missing bar is a failure, not a hang).
- [ ] `selectionBar(page)`, `selectRange(page, {start, end, nth})` (a partial range over one paragraph text node, dispatching `selectionchange` once), `tapHighlight(page, nth)`, `rightClickHighlight(page, nth)` and `readNote(page, id)` — one copy of the publication-frame lookup replaces the duplicates in `reader.spec.ts`, `accessibility.spec.ts` and `reader-input.spec.ts` (tests-copy-review finding 8).
- [ ] tooling guard — a `node --test` case in `scripts/` (or an `rg` step in the migration task) asserts 0 occurrences of the literal "Highlight selection" in `e2e/` and `src/` (FR-37, NFR-11).

**New spec `e2e/annotation-bar.spec.ts` — bar, keys, right-click (browser preview, 390x844 touch and 1280x800 desktop).**

- [ ] `SelectionBar` on selection — selecting a passage shows `role=toolbar` named `Annotation` with exactly two buttons, `Highlight` and `Add note`, in that order, no `Remove`, no `Export quote`; the DOM has no element named "Highlight selection" (FR-01, FR-02, FR-13). Error scenario: a collapsed caret and a whitespace-only selection show no bar (FR-02 negative, EC-01).
- [ ] `SelectionBar` on highlight tap (390x844, touch) — tap on a highlight with a note shows `Edit note` and `Remove`; a highlight without a note shows `Add note` and `Remove`; the scroll/page offset (the relocate locator) is unchanged and the book map stays closed; a tap beside the highlight still turns the page (FR-03, §9.1, FR-38). Error scenario: a tap on a mark whose highlight is pending removal opens nothing (EC-35).
- [ ] right-click — `click({button:'right'})` on a highlight opens the same bar and the page's `contextmenu` event is default-prevented; a right-click on plain text is not default-prevented and opens no bar (FR-04, EC-30). Asserted with a `contextmenu` listener recording `defaultPrevented` in the page.
- [ ] placement — on a coarse pointer (emulated touch context) the bar's box is below the selection rects and does not intersect them; on a fine pointer it is above; a selection at the top edge on desktop flips the bar below; a selection at the bottom edge on touch flips above; the bar stays inside the viewport at 390x844 and 1280x800 (FR-05, EC-32).
- [ ] targets — every bar button's bounding box is at least 48 x 48 px and neighbours are 8 px apart; each has an accessible name from the catalog; on desktop hovering shows the tooltip (`title`), on touch no `title` is set (FR-06, NFR-03, NFR-04).
- [ ] keyboard — with the bar open, Tab visits the buttons in visual order and each shows the focus ring (`chrome.focus`, 2 px, contrast measured >= 3:1); the bar does not take the text selection when pressed (`pointerdown` default-prevented: the selection survives a click on `Add note`) (FR-06, §11).
- [ ] `Highlight` — one `.highlight` mark appears, the selection and bar are cleared, `document.activeElement` is `section.reader` (the frame's focus return) and no toast exists; after reload exactly one highlight persists (FR-07).
- [ ] keys H, N, Escape — `H` highlights the selection like the button; `N` highlights and opens the note sheet; `Escape` closes the bar and drops the selection with no highlight created; lower- and upper-case both work; `Ctrl+H`, `Meta+H`, `Alt+N`, an IME composition (`isComposing`) and a held key (`repeat`) do nothing; with no bar target `H` and `N` do nothing and `E` never acts, with or without a bar (FR-10, FR-11, FR-12, FR-13, EC-28, EC-29). Error scenario: typing `h`, `n` and `e` in the note textarea enters the letters and fires no action.
- [ ] key order — with the note sheet open `Escape` closes the sheet first and the bar stays closed; with only the bar open `Escape` closes the bar and a second `Escape` does what it did before this change (opens nothing new) (§5.1 H, goBack order).
- [ ] no export quote — on a selection and on a highlight the toolbar has no `Export quote` and `E` leaves the DOM unchanged (FR-13).
- [ ] page-turn safety — a drag selection released at the page edge and a cancelled selection leave the reading position unchanged; a swipe on a bar button does not turn the page (FR-38, EC-34).
- [ ] bar latency — on Chromium, 20 samples of `selectionchange` to bar visible measured with `performance.now()` in the page; the 95th percentile is at most 100 ms (NFR-01). Not measured on WebKit.

**Note sheet (`e2e/annotation-bar.spec.ts`, same spec).**

- [ ] `NoteSheet` opens — `Add note` on a selection creates the highlight and opens a `<dialog>` with a labelled textarea (name from `noteLabel`), focused, and a `Done` button; the top bar and a strip of the page remain visible; at 390x844 it is a compact bottom sheet and at 1280x800 the §6.3.1 side sheet (FR-08, FR-14, EC-36).
- [ ] prefilled — `Edit note` opens it with the stored note; `Done` with no change saves nothing (the save counter is unchanged) (FR-09, EC-03).
- [ ] save on every change — with the Playwright clock (`page.clock`), typing "abc" and advancing 600 ms persists "abc" without `Done` (FR-15). Typing 10 characters across 1 s persists at most 2 trailing saves plus 1 on close, and the final stored note is the full text (NFR-08, EC-26). Error scenario: closing within 100 ms of the first keystroke still saves via `flush()`.
- [ ] every way out saves — in four separate runs `Done`, `Escape`, Back (`page.goBack()` or the in-app back handler), and a tap on the page each persist the typed text and close the sheet; the page tap on a page-turn zone does not turn the page; a backdrop tap closes through the dialog (FR-16, EC-37). None discards text.
- [ ] empty note — clearing a note to empty, or entering only spaces and newlines, stores `''` and leaves a plain highlight that still renders; `Add note` opened and closed untouched leaves a plain highlight with no note (FR-17, EC-03).
- [ ] limit — the textarea has `maxlength="200000"`; pasting 200001 characters stores 200000 (FR-31, §4.3 step 4).
- [ ] focus — after closing the sheet, focus is on `section.reader` (FR-18).
- [ ] hostile text — a note `<b>x</b><img src=x onerror="window.__x=1">` is displayed as literal text in the sheet and the book map and `window.__x` stays undefined (security).
- [ ] book close and hide while the sheet is open — with an unsaved draft, closing the book, `pagehide` and `visibilitychange` to hidden each persist the draft (`flush()` before the pending commit, EC-23).

**Remove and Undo (`e2e/reader-input.spec.ts`, migrated and extended).**

- [ ] bar `Remove` — closes the bar, hides the mark, shows the `Toast` `Highlight removed` with `Undo` (`exact: true`); storage still holds the highlight with the save counter unchanged while the toast is showing; after 6 s the toast is gone and, after reload, the highlight is gone (FR-19, FR-20, NFR-06). The existing test at `reader-input.spec.ts:242` waits for the toast end: its wait is aligned with 6 s (§5.4 OQ-11).
- [ ] `Undo` — the highlight returns with the same ID, range and note "keep me"; the Undo control is gone; one reload later exactly one highlight exists and the save counter never moved (FR-21). Error scenario: `Undo` after the 6 s has passed is not available.
- [ ] commit triggers — separate runs: a page turn, the export action, a second removal, a merge, `pagehide` and closing the book each commit the pending change once (save counter +1) while the toast is showing (FR-20, FR-34, NFR-07). After `pagehide` and a reload the removal holds.
- [ ] one delete path — deleting the same highlight from the book map `Delete` and from the bar `Remove` produces the same toast text, same Undo, and the same number of saves at commit; the hide/restore of the map card and the page mark agree (FR-22).
- [ ] second removal — removing highlight 2 while the toast of highlight 1 is showing commits 1 once and shows one toast for 2 (FR-34, EC-20).
- [ ] focus after Undo — Undo from the book map returns focus to the card's `.quote` (existing test `reader-input.spec.ts:~205`, kept) and Undo from the bar toast returns focus to the reader surface.
- [ ] restore by re-highlighting — highlighting the just-removed passage while its toast is pending restores it with its note and shows no toast (OQ-07, existing test `reader-input.spec.ts:190`, migrated).
- [ ] save failure — with the mocked native save rejecting once, the commit shows the `SaveStatus` failed banner with Retry, and `Retry` resubmits a snapshot that contains the removal or merge (EC-27). Tauri-mock spec.

**Merge flows (new `e2e/annotation-merge.spec.ts`).** One paragraph of known text, highlights created through the real bar with `selectRange`.

- [ ] overlap — highlight "abcdef", then select "def ghi" and press `Highlight`: one `.highlight` remains spanning "abcdef ghi", the book map shows one card, and the `Highlights merged` toast with `Undo` shows (FR-23, FR-26, FR-29).
- [ ] touch and gap — a highlight ending exactly where the new selection starts merges; a highlight one character before the new selection (one space between) does not merge and there are two highlights; touch across an inline element boundary (the selection starts in text after `<em>…</em>` that ends the highlight) merges (FR-23, EC-08, EC-09).
- [ ] inside and equal — selecting inside a highlight and the identical range creates nothing, shows no toast and leaves ID and note unchanged; inside A while touching B merges A and B (FR-24, EC-10, EC-11).
- [ ] three-way — A, gap, B exist; a selection bridging A and B merges both into one with the union range and the `Highlights merged` toast; Undo restores both with their IDs (FR-25, FR-30).
- [ ] notes — A has "A" and B has "B", B created first but later in the document: the merged note reads "A\n\nB" (verified in the book map and in the sheet via `Edit note`); a highlight with no note adds nothing; the survivor ID is the earliest-created one (read from the persisted state after the toast) (FR-27, FR-28).
- [ ] Undo — after a three-highlight merge `Undo` brings back all three marks, each with its own note and ID, on the page and in the book map; the save counter has not moved; after reload the originals persist (FR-30, NFR-06).
- [ ] commit — after the toast ends the persisted state holds one highlight with the survivor ID and joined note; reload shows the same (FR-29). `pagehide` during the toast commits the merge once (NFR-07).
- [ ] merge during a pending removal — a removal toast is showing and a new overlapping selection merges: the removal commits once and the merge toast replaces it; a selection that only creates a highlight does not commit the pending removal (FR-34, EC-21).
- [ ] note sheet over a merge — `Add note` (and `N`) on an overlapping selection makes the merge pending with its toast and opens the sheet on the survivor with the joined note; closing the sheet unchanged keeps `Undo`; the first saved note change commits the merge and removes `Undo` (OQ-12, EC-22). Error scenario: Undo clicked after typing is not offered, so the typed note is never discarded.
- [ ] survivor actions — with a merge pending, `Remove` on the survivor commits the merge first and then shows the removal toast (EC-22).
- [ ] refusal at the note cap — two highlights whose joined note would be 200001 characters (notes seeded through the stored state) are not merged: both remain, no new highlight is made, the `Not merged: the combined note is too long.` toast shows with no action and no save happened; with a joined note of exactly 200000 the merge succeeds (FR-31, FR-33, EC-14).
- [ ] refusal at the text or range cap — seeded highlights with a `text` near 200000 and with a `cfi` near 8192 refuse with the matching copy and change nothing (FR-31, EC-15).
- [ ] refusal copy — each of the four refusal lines is read from the catalog (the test imports the catalog), is dismissed by a tap elsewhere, a page turn or the 6 s end, and no highlight changed (FR-33, EC-39).
- [ ] conflicted highlight — with the mocked native layer serving a journal where one highlight has two heads (reuse the mock of `materialization-reviews.spec.ts` if it provides it; see OQ-17), an overlapping selection is refused with the `conflict` copy, no highlight is created and the conflict is still listed for review; the unconflicted control case merges (FR-32, EC-16). In the plain browser preview the conflict set is always empty, so only the control case runs there.
- [ ] different sections — highlights exist in sections 2 and 3; a selection in section 2 merges only section-2 candidates and never changes a section-3 highlight (EC-07, replaces the cross-section merge row).
- [ ] legacy CFI — a stored highlight whose CFI does not resolve is left untouched, is not a candidate, and a new selection over its text is created normally (EC-04).
- [ ] reverse selection — a backward drag (focus before anchor) over a highlight merges identically to the forward one (EC-13).
- [ ] large book — a book seeded with 2000 highlights (300 in the section) merges one selection without a visible freeze; the bar appears within the NFR-01 limit (EC-41). Chromium only.
- [ ] hostile text — merging two highlights whose text/note contain markup keeps both as text in the map and export (security).

**Migration of the existing call sites (FR-37).**

- [ ] `e2e/reader.spec.ts:59`, `e2e/reader-input.spec.ts` (6 call sites: lines 160, 183, 197, 225, 228, 251), `e2e/accessibility.spec.ts` (166, 389) — all 9 literal uses go through `highlightSelection(page)`; `createHighlight()` in `accessibility.spec.ts` is rebuilt on it; the suites pass in Chromium and WebKit, and `rg "Highlight selection" e2e src` prints nothing after the commit that removes the button (NFR-11). The migration commit and the UI commit are the same, so the suite is never red.
- [ ] `reader-input.spec.ts:148` "a tap on a highlight opens it" becomes "opens the bar": asserts `Edit note` and `Remove` and an unchanged page offset instead of the map's `.highlight .quote` (finding 3).
- [ ] `reader-input.spec.ts:216` "a tap in the margin drops a selection" waits for the bar (`toolbar` named `Annotation`) instead of the old button, then asserts the bar is gone and the page did not turn (finding 2).
- [ ] `e2e/reader.spec.ts:59` smoke test still exports Markdown after a highlight made through the bar; `e2e/materialization-lifecycle.spec.ts:495` and the library specs that count highlights are run unchanged and stay green (regression).

**Appearances, accessibility and motion (`e2e/accessibility.spec.ts` extended).**

- [ ] Paper, Night and E-ink — in each appearance the bar surface, edge, radius and the sheet surface resolve to the bible chrome tokens (computed style compared with the token values read from the stylesheet, no literal colour in the component source); text contrast of the bar labels and the sheet is at least 4.5:1 in all three; in E-ink strokes are 2 px solid with no grey fill and pressing a button inverts instantly with a 0 ms transition (FR-36, NFR-04, EC-38, EC-40).
- [ ] reduced motion — with `prefers-reduced-motion: reduce` and in E-ink, the bar and sheet appear in one frame: computed `transition-duration` and `animation-duration` are 0 (EC-40).
- [ ] accessible names — every bar button and the textarea have a non-empty accessible name; the dialog has a title and the page behind it is `inert` (NFR-04).
- [ ] tab-order walk — the existing `accessibility.spec.ts` tab-order test is extended with the bar's buttons in visual order; the note-field radius and height tests are kept (FR-06).

**Close, lifecycle and sync interplay.**

- [ ] `e2e/reader-lifecycle.spec.ts` — closing the book with a pending removal, a pending merge, and an open note sheet with an unsaved draft commits each exactly once, before the reader lease is released (EC-23, EC-24). Error scenario: closing while the mocked `replaceMarks` is still awaiting does not write into the next opened book (stale continuation dropped).
- [ ] manual sync while a change is pending (Tauri-mock spec, `foreground-sync.spec.ts` style) — running "Synchronize now" with a merge pending publishes only the committed pre-merge state; after the toast ends a second run publishes the merge (EC-25). The reader lease keeps materialization off the open book.
- [ ] concurrent edit of an absorbed highlight (`src/lib/sync` engine unit test with two devices, no UI) — device 1 commits a merge that tombstones B, device 2 edits B's note; after merging both journals the edit is preserved for review and not silently dropped (P3, EC-25). This is a regression check of existing behaviour: a failure is filed as a defect and not as a spec change.
- [ ] no native change — `git diff --stat -- src-tauri/` is empty for this work, `npm run test:tooling` and the existing `lib.rs` command-count asserts stay at 49 without edits (NFR-09). The Rust suite is run once for the record (`cargo test --manifest-path src-tauri/Cargo.toml --lib --locked`), alone.

**Bible and strings (documentation).**

- [ ] FR-39 — a `node --test` policy check (or a review step) confirms bible §6.4 and §12 item 7 contain the earliest-ID rule, the cap and conflict refusals and the `Highlights merged` toast, and that `npm run test:tooling` still passes after the docs edit.

### 7.3 Acceptance tests

<!-- OWNER: sp-pm (initial draft), sp-qa (enrichment).
     Map each FR to at least one acceptance test.
     "Existing tests affected" lists tests that must break or be updated
     because the FR changes existing behaviour. Leave blank for net-new behaviour.

     UI-visible FRs: every FR that produces, modifies, or controls a user-visible
     surface (component, screen, state, motion, layout, copy that appears on
     screen) MUST have at least one acceptance test row whose Then clause asserts
     compliance with ${docs-root}/canon/ui-design-bible.md — e.g. "Then the empty
     state renders the EmptyState component in its `idle` variant per canon
     §components.EmptyState". Use canon vocabulary (component names, state IDs,
     token IDs) rather than generic prose. sp-qa enforces this in its
     UI-compliance coverage step. If the canon file is absent, sp-qa surfaces
     the canon-absent notice instead and tests fall back to feature-intrinsic
     assertions. -->

| FR | Given | When | Then | Existing tests affected |
|----|-------|------|------|------------------------|
| FR-01 | The reader is open with a text selected | The selection is made | No button named "Highlight selection" exists in the DOM; the annotation bar is shown instead (§6.4) | reader.spec.ts:59; reader-input.spec.ts 160,183,197,225,228,251; accessibility.spec.ts 166,389 |
| FR-01 | The reader is open with nothing selected | The page is inspected | Only the book and the chapter time are on screen (P1, §6.1); no bar and no floating button | reader-input.spec.ts margin-tap test |
| FR-02 | A passage is selected by pointer | The selection settles | The annotation bar shows exactly `Highlight` and `Add note` per §6.4, with the icon token for each, and no `Remove` |  |
| FR-02 | A selection is collapsed to a caret | The selection changes | No bar is shown |  |
| FR-03 | A highlight with a note exists | The reader taps it at 390x844 | The bar shows `Edit note` and `Remove`, the page offset is unchanged and the book map does not open (§9.1) | reader-input.spec.ts:~137 |
| FR-03 | A highlight with no note exists | The reader taps it | The bar shows `Add note` and `Remove`; a tap beside the highlight still turns the page (§9.1) |  |
| FR-04 | A highlight exists on desktop | The reader right-clicks it | The same bar as FR-03 opens and no browser context menu shows |  |
| FR-04 | Text without a highlight | The reader right-clicks it | No annotation bar opens |  |
| FR-05 | A selection near the top of the viewport on desktop | The bar opens | The bar flips below the selection and its box does not intersect the selection rectangles (§6.4) |  |
| FR-05 | A selection on touch | The bar opens | The bar is below the selection |  |
| FR-06 | The bar is open | Each action is measured | Each action box is >= 48 x 48 px with 8 px gaps, has an accessible name from the annotation catalog, and on desktop a tooltip on hover (§6.4, icon token) | accessibility.spec.ts tab-order walk |
| FR-06 | The bar is open on a keyboard | Tab is pressed | Focus moves through the actions in visual order with a visible focus ring (§11) |  |
| FR-07 | A passage is selected | `Highlight` is activated | One highlight renders, the selection is cleared, the bar is closed, focus is on `section.reader`, and no toast shows (§6.4) | accessibility.spec.ts createHighlight focus tests |
| FR-07 | A passage is selected and persisted state is reloaded | `Highlight` is activated then the page reloads | Exactly one highlight is persisted |  |
| FR-08 | A passage is selected | `Add note` is activated | A highlight exists and the note sheet is open with an empty focused textarea |  |
| FR-08 | The note sheet was opened from `Add note` and left empty | The sheet is closed | The highlight remains plain, with no note (FR-17) |  |
| FR-09 | A highlight with a note exists | `Edit note` is activated | The note sheet opens with the textarea containing the existing note |  |
| FR-09 | A highlight exists | `Edit note` is activated then Done with no change | The note is unchanged |  |
| FR-10 | A passage is selected | `H` is pressed | A highlight is created as for `Highlight` |  |
| FR-10 | No selection and no active highlight | `H` is pressed | Nothing changes |  |
| FR-11 | A passage is selected | `N` is pressed | A highlight is created and the note sheet opens |  |
| FR-11 | Focus is in the note textarea | `N` is typed | The letter is entered in the note and no new action fires |  |
| FR-12 | The bar is open | `Escape` is pressed | The bar closes, the selection is dropped, and no highlight is created or changed |  |
| FR-12 | A highlight is active in the bar | `Escape` is pressed | The highlight and its note are unchanged |  |
| FR-13 | The bar is open on a selection | The bar is inspected and `E` is pressed | No `Export quote` action exists and `E` does nothing |  |
| FR-13 | The bar is open on a highlight | The bar is inspected | Only `Edit note` or `Add note`, and `Remove` are offered |  |
| FR-14 | The reader is open | `Add note` is activated | A compact bottom sheet in the §6.3.1 pattern shows a labelled textarea and `Done`, with the top bar and a strip of the page visible, using canon tokens for sheet surface and radius |  |
| FR-14 | The sheet is open at 390x844 and in E-ink | The layout is inspected | The sheet does not cover the whole page and uses 2 px solid strokes with no grey fills in E-ink (§8.2) |  |
| FR-15 | The note sheet is open | The reader types "abc" and waits 600 ms | The note "abc" is persisted without pressing `Done` | accessibility.spec.ts note-field radius and height tests |
| FR-15 | The note sheet is open | The reader types 10 characters in 1 s | Persisted saves in that burst are <= 3 and the final note is the full text |  |
| FR-16 | The note sheet is open with text typed | `Done`, `Escape`, Back, then a tap on the page are each used in separate runs | Each run saves the text and closes the sheet; none discards it |  |
| FR-16 | The sheet is open | A tap lands on a page-turn zone | The note is saved, the sheet closes, and the page does not turn |  |
| FR-17 | A highlight has the note "x" | The note is cleared and the sheet closed | The highlight persists with an empty note and still renders |  |
| FR-17 | A highlight has a note | The note is set to only spaces | The note is stored as empty |  |
| FR-18 | The sheet is closed | Focus is checked after `Done` | Focus is on the reader text (§6.4) |  |
| FR-19 | A highlight exists | `Remove` is activated | The bar closes, the highlight is hidden, and the §6.7 toast `Highlight removed` with `Undo` shows | reader-input.spec.ts:~249 |
| FR-19 | A highlight exists | `Remove` is activated and the toast is left | The toast ends after 6 s (§6.7; corrected from 10 s by sp-qa, see OQ-11) and the highlight is gone after reload | reader-input.spec.ts:~249 |
| FR-20 | A highlight is removed and the toast is showing | The app state is read before the toast ends | Storage still holds the highlight with no outbox row |  |
| FR-20 | A highlight is removed and the toast is showing | The book is closed | The removal is committed once |  |
| FR-21 | A highlight is removed | `Undo` is activated | The highlight returns with the same ID, range and note "keep me", and `Undo` is gone | reader-input.spec.ts:~197,~213 |
| FR-21 | A highlight is removed | `Undo` is activated, then the page reloads | Exactly one highlight exists with the original ID and no tombstone or extra operation was created |  |
| FR-22 | A highlight is deleted in the book map | `Delete` is activated | The same `Highlight removed` toast, deferred commit and Undo apply as for the bar `Remove` |  |
| FR-22 | A highlight is removed from the bar | The code path is inspected by a unit or e2e spy | Both entry points call one `deleteHighlight` |  |
| FR-23 | A highlight covers "abcdef" | "def..." overlapping it is selected and highlighted | One highlight remains spanning the union and no duplicate exists |  |
| FR-23 | A highlight ends exactly where a new selection starts | The new selection is highlighted | The two merge into one highlight |  |
| FR-23 | Two highlights are separated by a gap of one character | A new selection is made after the second | No merge occurs and there are two highlights |  |
| FR-24 | A highlight covers a passage | A selection inside it is highlighted | No new highlight is created and the existing highlight, ID and note are unchanged |  |
| FR-24 | A highlight covers a passage | The identical range is highlighted again | One highlight remains, with no toast | reader-input.spec.ts:~197 |
| FR-25 | Two highlights A and B exist | A selection spanning both is highlighted | One highlight remains and its range spans A through B |  |
| FR-25 | Three highlights in a chain | A selection touches only the first and the third | The second is merged only if the union overlaps or touches it; otherwise two highlights remain |  |
| FR-26 | Overlapping highlights in one section, the earlier in an inline element | They are merged | The union cfi is valid and its quote text is in document order |  |
| FR-26 | Highlights exist in section 2 and in section 3 | A selection in section 2 is highlighted | Only section-2 highlights are candidates and no section-3 highlight changes (EC-07; replaces the cross-section merge row, which cannot happen, §5.4) |  |
| FR-26 | A highlight selected in reverse (end before start) | It is merged | The result is identical to the forward selection |  |
| FR-27 | A has the note "A" and B has "B", B being later in the document but created first | They are merged | The note is "A\n\nB" in document order |  |
| FR-27 | A has the note "A" and B has no note | They merge | The note is "A" with no leading or trailing blank lines |  |
| FR-28 | A created at 10:00 and B at 10:05, B earlier in the document | They merge | The survivor ID is A's |  |
| FR-28 | A and B have equal creation times | They merge | The survivor is the lower ID |  |
| FR-29 | A merge happens | The toast is read | `Highlights merged` with `Undo` shows per §6.7, and storage is unchanged until it ends |  |
| FR-29 | A merge happens and the toast ends | The page reloads | One highlight exists, with the survivor ID and the joined note |  |
| FR-30 | Three highlights are merged | `Undo` is activated | All three return with their IDs, ranges and notes, and the survivor has its original note |  |
| FR-30 | A merge happened | `Undo` is activated and the outbox is checked | 0 operations were staged by merge and Undo together |  |
| FR-31 | The joined note would be 200001 characters | The merge is attempted | No merge, both highlights unchanged, and the notice shows |  |
| FR-31 | The joined note is exactly 200000 characters | The merge is attempted | The merge succeeds |  |
| FR-31 | The union cfi would exceed 8192 characters | The merge is attempted | The merge is refused and highlights are unchanged |  |
| FR-32 | A highlight is in an unresolved annotation conflict | A selection overlapping it is highlighted | No merge, no new highlight, the notice shows, and the conflict set is unchanged |  |
| FR-32 | A highlight is not in conflict | A selection overlapping it is highlighted | The merge proceeds |  |
| FR-33 | A merge is refused | The notice is read | It states the highlights were not merged and the reason in the annotation catalog wording, as a §6.7 notice, and nothing is persisted |  |
| FR-33 | A merge is refused | The reader taps elsewhere | The notice is dismissed and no highlight changed |  |
| FR-34 | A removal toast is showing | A second highlight is removed | The first is committed and the toast now covers the second only | reader-input.spec.ts:~249 |
| FR-34 | A removal toast is showing | A merge happens | The removal commits once and the merge toast replaces it |  |
| FR-35 | The annotation catalog exists | `strings.test.ts` runs | Same keys in en and it, no markup, English verbatim `Highlight`, `Add note`, `Edit note`, `Remove`, `Highlight removed`, `Undo`, and distinct non-empty Italian | strings.test.ts keyDifference |
| FR-35 | The app language is forced to en | The bar is rendered | All labels show the English catalog value with `Undo` matched by `exact: true` | strings.test.ts:502 |
| FR-36 | Each appearance is active | The bar and sheet render | Colors, radius and spacing resolve to bible chrome tokens; no hard-coded values; E-ink shows no grey fills and inverts instantly on press | accessibility.spec.ts |
| FR-36 | Night is active | Contrast of the bar text is measured | >= 4.5:1 |  |
| FR-37 | The e2e tree is searched | `rg "Highlight selection" e2e src` runs | 0 matches, and every former call site uses `highlightSelection(page)` from `e2e/support/annotation.ts` | all 9 e2e call sites listed under FR-01 (reader 1, reader-input 6, accessibility 2) plus the removed `App.svelte` markup |
| FR-37 | The migrated suite runs | `npm run test:e2e` runs | The migrated reader, reader-input and accessibility specs pass in Chromium and WebKit |  |
| FR-38 | A drag selection is made at the page edge | The selection is released | The page does not turn | reader-input.spec.ts:~220 |
| FR-38 | A selection is cancelled with `Escape` | The reading position is read | It is unchanged |  |
| FR-39 | The change is merged | The bible is read | §6.4 and §12 item 7 state the earliest-ID rule as decided, the cap refusal and the `Highlights merged` toast |  |
| FR-02 | A passage is selected at 1280x800 in Paper | The bar is inspected | The Selection bar renders per canon §6.4 as `role=toolbar` named `Annotation` with Icon buttons (§5.1), `chrome.surface`, a 1 px `chrome.overlay-edge`, `radius.overlay` and no shadow | |
| FR-03 | A highlight with a note is tapped, then one without | The bar is inspected | The Selection bar shows its `highlight-noted` state (`Edit note`, `Remove`) and its `highlight-plain` state (`Add note`, `Remove`) per canon §6.4, with no `Highlight` action | |
| FR-03 | Two legacy highlights overlap and are tapped where they overlap | The tap lands | The bar opens for the one the hit test returns, and a later selection over both merges them (EC-31) | |
| FR-03 | A mark whose highlight is pending removal | A late tap event arrives for that mark | No bar opens (EC-35) | |
| FR-05 | The viewport is 390x844 and a selection fills it | The bar opens | The bar uses the side with more room and stays inside the viewport (EC-32, CANON GAP in §6.1) | |
| FR-08 | A selection overlaps an existing highlight | `Add note` or `N` is used | The merge is pending with its toast, the note sheet opens on the survivor with the joined note, closing it unchanged keeps `Undo`, and the first saved change commits the merge and ends `Undo` (OQ-12) | |
| FR-10 | A highlight is the bar target | `H` is pressed | The bar closes and the highlight is unchanged (§5.1 H) | |
| FR-10 | A selection is active | `Ctrl+H`, `Alt+H`, `Meta+H`, a held `H`, or `H` during IME composition is used | No highlight is created (EC-28, EC-29) | |
| FR-11 | A highlight is the bar target | `N` is pressed | The note sheet opens on that highlight with its note | |
| FR-12 | The note sheet is open over an open bar | `Escape` is pressed | The sheet saves and closes first; the bar and highlights are unchanged (§5.1 H, goBack order) | |
| FR-14 | The viewport is 1280x800 | `Add note` is activated | The note sheet is the §6.3.1 side sheet at `panel.width` with a compact height (EC-36, CANON GAP) | |
| FR-15 | The note sheet is open with a draft typed less than 500 ms ago | The book is closed or the page is hidden | The draft is saved before the pending commit and before the lease is released (EC-23) | |
| FR-16 | The note sheet is open | Back is used (Android back or browser back) | The note is saved and the sheet closes, and the book stays open | |
| FR-19 | A highlight is removed from the bar | The `Toast` is inspected | It renders per canon §6.7 as one line at the top with the `Highlight removed` text and an `Undo` action, lasting 6 s, waiting while hovered or focused, and ending on a page turn | |
| FR-20 | A removal toast is showing | The page is turned, export is used, `pagehide` fires or the page becomes hidden | The removal is committed once in each case (EC-23) | |
| FR-22 | A highlight is deleted once from the book map and once from the bar | Toast text, `Undo`, 6 s duration and the saves at commit are compared | They are identical for both entry points | |
| FR-23 | A highlight ends in an `<em>` and the selection starts in the text after it | The selection is highlighted | The two merge (touch across an element boundary, EC-08) | |
| FR-23 | A selection overlaps one highlight and extends past it | It is highlighted, then `Undo` is used | The highlight grows keeping its ID and note and `Undo` restores the original range (EC-12) | |
| FR-24 | A selection is inside highlight A and touches highlight B | It is highlighted | A and B merge, and no `contained` no-op happens (EC-10) | |
| FR-25 | A, B and C form a chain where only A and B touch the selection | The selection is highlighted | C is absorbed when it touches the grown union and is left alone when a gap of 1 separates it (closure rule) | |
| FR-29 | A merge toast is showing | The `Toast` is inspected | It renders per canon §6.7 with `Highlights merged` and `Undo`, 6 s, one toast slot (EC-39) | |
| FR-31 | A merged value would be exactly at the caps (note 200000, text 200000, cfi 8192) | The merge is committed | The persisted highlight passes the journal validator, and the next sync run publishes it without a stall | |
| FR-33 | A merge is refused for each of the four reasons | The `Toast` is inspected | Each shows its `notMerged` line per canon §6.7 as a notice with no action, 6 s, and no highlight is created or changed (EC-39) | |
| FR-34 | A removal toast is showing | A merge is refused | The pending removal is committed and the refusal notice replaces the toast (EC-39) | |
| FR-34 | A selection only creates a plain highlight while a toast is pending | `Highlight` is used | The pending change is not committed (EC-21) | |
| FR-36 | `prefers-reduced-motion` or E-ink is active | The bar and sheet open | They appear in one frame with `motion.controls` and `motion.toast` at 0 (EC-40) | |
| FR-38 | A selection is dragged into a page-turn zone and a bar button is swiped | The pointer is released | The page does not turn and the reading position is unchanged | |

---

## 8. Open Questions

<!-- All agents may append to this section. No agent removes another's entries.
     Mark resolved items with [RESOLVED] and the resolution, do not delete them. -->

- [ ] **OQ-01** — [ASSUMED] The merge toast reads `Highlights merged` with `Undo`. The bible names only the Undo of a merge, not its toast copy. Confirm the wording.
- [x] **OQ-02** — [RESOLVED by design, §5.4] [ASSUMED] The whole merge is deferred like a removal: the survivor's merged range and note are not persisted until the toast ends, and the display shows the merged result meanwhile.
- [ ] **OQ-03** — [ASSUMED] The earliest-created highlight keeps its ID (the bible marks this "Proposed, to confirm"). Ties on creation time go to the lowest ID.
- [ ] **OQ-04** — [ASSUMED] At the cap the merge is refused and nothing is truncated, with a §6.7 notice. The notice copy is to be written in the annotation catalog (proposed: "Not merged: the combined note is too long."). No new highlight is made for that selection.
- [ ] **OQ-05** — [ASSUMED] A highlight in an unresolved annotation conflict (`annotationConflicts`) is never merged, and the overlapping selection creates nothing. This follows P3 and D1. The assessment says to check the conflict set, but did not fix the behaviour.
- [ ] **OQ-06** — [ASSUMED] Note saves are coalesced with a 500 ms debounce while typing, flushed on close of the sheet and of the book. The assessment leaves debounce or coalescing to this spec.
- [ ] **OQ-07** — [ASSUMED] A selection inside, or identical to, an existing highlight creates nothing and shows no toast. Highlighting the just-removed passage while its toast is pending still restores it with its note (existing behaviour kept).
- [x] **OQ-08** — [RESOLVED, §5.4: PR #67 covers it] [ASSUMED] Sync status in the reader toolbar is out of scope on the basis that PR #67 (sync cloud) already covers it. The assessment says PR #67 covers the cloud icon, but it was not verified whether the icon shows "not yet synced" as P5 requires. The architect should confirm.
- [ ] **OQ-09** — [ASSUMED] The new strings (about 8 to 10) live in one new `AnnotationStrings` catalog (en and it); older inline reader strings stay as they are, and the visible language remains English.
- [x] **OQ-10** — [RESOLVED, §5.4: role=toolbar named "Annotation"] [ASSUMED] The bar's ARIA role and accessible name (for example `toolbar` named "Annotation") are chosen by the architect so the e2e helper can pin them.
- [x] **OQ-11** — [RESOLVED by sp-qa: the bible §6.7 and the code (App.svelte:1814) use 6 s, not 10 s; the FR-19 acceptance row is corrected to 6 s] [ASSUMED] The toast duration stays 10 s as in the existing removal toast.
- [ ] **OQ-12** — [ASSUMED] A selection that bridges several highlights merges all of them. A merge also applies to a highlight tapped and extended, and to `Add note`/`N`, which merge before opening the sheet on the survivor.
- [ ] **OQ-13** — The product vision has no conflict with this work; no blocking vision flag.
- [ ] **OQ-14** — [OQ-CANON-GAP] The bible §6.4 gives no surface, edge or radius token for the Selection bar; the §6.7 Toast card values are assumed (EC-38). The tests in §7.2 assert them as the §6.7 values and will need updating if the owner picks others.
- [ ] **OQ-15** — [OQ-CANON-GAP] §6.4 says "compact bottom sheet" but §6.3.1 switches to a side sheet at 600 px (EC-36). The side sheet is assumed and tested at 1280x800.
- [ ] **OQ-16** — [OQ-CANON-GAP] No copy is named for the merge and refusal toasts (OQ-01, OQ-04); the bible does not say where the bar goes when neither side has room (EC-32); it names no note sheet title; and §5 icon token asks for visible labels while §6.4 says accessible names and tooltips (§5.4). Tests read the strings from the catalog, so a copy change needs no test change, but the placement and label rules are pinned as the architect assumed them.
- [ ] **OQ-17** — Testability, not blocking. Vitest has no DOM, so the Svelte components (`SelectionBar`, `NoteSheet`) and the `App.svelte` branches (the `fail(e)` reaction to a rejecting `unionRange` or `replaceMarks`, EC-05 and EC-06; focus return; the 500 ms throttle) can only be exercised in Playwright. The engine rejections are covered at engine level in §7.1, the `App` reaction only by review of the code. Suggestion for sp-architect: if the throttle timer takes an injectable clock (or is a tiny pure module), its timing can be unit tested; otherwise `page.clock` in e2e is used (§7.2).
- [ ] **OQ-18** — Which of `text-too-long` and `range-too-long` is reported when both caps are exceeded is not specified (§5.1 A). §7.1 pins a stable result, not a chosen one. Proposed: `text-too-long` first. sp-architect to confirm.
- [ ] **OQ-19** — NFR-12 asks for at least 95% branch coverage of `highlight-merge.ts`. `package.json` has no coverage provider (no `@vitest/coverage-v8` found), so the figure cannot be measured today. Adding a dev dependency and a lockfile change needs owner approval. Until then the result is reported as unmeasured and the case table in §7.1 is the substitute; do not report this NFR as passed.
- [ ] **OQ-20** — FR-32 in e2e: the conflict set is empty in the browser preview. §7.2 reuses a mocked native journal with two heads only if one exists (`materialization-reviews.spec.ts` is the likely source and was not read here). If none exists, FR-32 is covered by unit tests (`highlight-merge` and `annotation-review`) alone and that limit is reported.
- [ ] **OQ-21** — Spec gap for sp-pm (§5.4, EC-17): a plain new highlight over 200000 characters or with a CFI over 8192 is still created and would produce an invalid operation. No test can assert a refusal that no FR requires. §7.1 adds no test for it; add an FR, or accept the gap.
- [ ] **OQ-22** — NFR-07 and FR-20 are verified through `pagehide`, `visibilitychange` and book close. A process kill before the IPC write lands loses the save, as for position saves today (§4.0 item 3). No test can cover a kill in Playwright; the limit is stated and not verified.
- [ ] **OQ-23** — §7.3 consistency fixes by sp-qa (no §1-6 change): FR-19 row 10 s corrected to 6 s; the FR-26 cross-section row replaced by the section-isolation row; the FR-37 row "12 call sites" corrected to the 9 e2e call sites the grep shows (reader 1, reader-input 6, accessibility 2) plus the removed `App.svelte` markup. §1 and §2 still say "about 12 e2e assertions" (FR-37 text is the sp-pm text): sp-pm to align. Not blocking.
- [ ] **OQ-24** — NFR-01 (100 ms p95) is measured on Chromium only with 20 samples; WebKit and a device WebView are not measured and no device run is claimed.
- [ ] **OQ-25** — No testability-blocking question exists: none of OQ-14 to OQ-24 prevents a test from being written. Escalation threshold not reached (0 FRs untestable as written).

---

## 9. Glossary

**Conditional** — omit this section if `parent_spec` is set and its §9 covers every domain term used in this spec.

<!-- If a parent_spec exists, inherit its glossary (spec §9).
     Only add terms here that are new to THIS spec or that refine
     a parent definition for this specific context.
     Do not redefine terms from the parent — reference them. -->


| Term | Definition |
|------|------------|
| | |
