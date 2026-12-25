> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-PLAN] Annotation bar, note sheet, Remove with Undo and overlap merge (Milestone A, FR-28)

```yaml
# metadata
project: minima
version: 1.0.0
context-priority: high
parent_plan: null
parent_milestone: null
```

**Date**: 2026-12-24
**Author**: sp-planner
**Status**: archived
**Archived-date**: 2026-12-24
**Spec ref**: `docs/specs/sp-20261224-annotation-bar-note-sheet-merge-spec.md`

---

## 1. Context

Milestone A of the UI conformance work (bible §6.4 and §9.1, spec FR-01 to FR-39): replace the floating "Highlight selection" button with the Selection bar, add the compact note sheet that saves on every change, route Remove through the existing deferred-commit "Highlight removed" Undo toast (one shared delete path with the book map), and merge a selection that overlaps, touches or lies inside existing highlights into one highlight (earliest-created ID kept, notes joined in document order, full Undo, refusals at the journal caps and for unresolved conflicts). The work is TypeScript and Svelte only: the native layer, the sync journal format and the 49 IPC commands are unchanged (NFR-09). Code assessment: `docs/specs/sp-20261224-annotation-bar-note-sheet-merge-assessment/consolidated-inputs.md`.

Sequencing: wave 1 holds the pure modules, the strings, the Icon names, the CSS and the contract-pinning tests (disjoint files); wave 2 the engine event changes and the two components; wave 3 the engine measurement and the App pending-change refactor; waves 4 to 6 are the serial App.svelte integration (bar plus e2e helper and migration of the 9 call sites in the same commit so the suite is never red, then merge, then note sheet); wave 7 the new e2e flows and the bible edit; wave 8 the verification run.

Out of scope [ASSUMED]: Layout (Scroll) and volume keys, Export quote and the E key (Milestone E), sync status in the reader toolbar (already covered by PR #67, spec §4.0 item 6), keyboard-only highlight start (known gap), any change under `src-tauri/`.

**Spec gaps** (flagged, not invented):
- ⚠️ OQ-21: a plain new highlight over 200000 characters or a CFI over 8192 is not refused (no FR); not planned.
- ⚠️ OQ-19: NFR-12 coverage (>= 95% branches) cannot be measured without a coverage provider; adding one needs owner approval, so it is reported as unmeasured.
- ⚠️ OQ-20: FR-32 in e2e depends on an existing two-head journal mock; otherwise unit tests alone cover it.
- ⚠️ OQ-14, OQ-15, OQ-16: canon gaps (bar surface/edge tokens, side sheet at 600 px, merge and refusal toast copy, placement with no room). Tasks mark them with `CANON GAP` comments; TASK-19 records the outcome in the bible.
- Spec Impact is "none: canon not bootstrapped" and Help Impact is "none" (no help system): no help-update wave is generated.
- No Rust or native task exists; spec §7 notes Vitest has no DOM, so component tasks use compile-level tests and behaviour is proven in the e2e tasks.

---

## 2. Dependency Graph

```mermaid
graph TD
    T01["TASK-01"]
    T02["TASK-02"]
    T03["TASK-03"]
    T04["TASK-04"]
    T05["TASK-05"]
    T06["TASK-06"]
    T07["TASK-07"]
    T08["TASK-08"]
    T09["TASK-09"]
    T10["TASK-10"]
    T11["TASK-11"]
    T12["TASK-12"]
    T13["TASK-13"]
    T14["TASK-14"]
    T15["TASK-15"]
    T16["TASK-16"]
    T17["TASK-17"]
    T18["TASK-18"]
    T19["TASK-19"]
    T20["TASK-20"]
    T03 --> T08
    T03 --> T09
    T04 --> T09
    T05 --> T09
    T04 --> T10
    T05 --> T10
    T01 --> T11
    T08 --> T11
    T02 --> T12
    T08 --> T12
    T03 --> T13
    T04 --> T13
    T06 --> T13
    T09 --> T13
    T12 --> T13
    T01 --> T14
    T11 --> T14
    T13 --> T14
    T10 --> T15
    T14 --> T15
    T15 --> T16
    T15 --> T17
    T15 --> T18
    T15 --> T19
    T16 --> T20
    T17 --> T20
    T18 --> T20
    T19 --> T20
```

---

## 3. Execution Waves

### Wave 1 — Pure modules, strings, Icon, CSS, contract pinning

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-01 | Pure module highlight-merge (planHighlight, finishMerge, HIGHLIGHT_LIMITS) | ✓ | — |
| TASK-02 | Pure module annotation-pending (pending removal or merge) | ✓ | — |
| TASK-03 | Pure module selection-bar-placement (placeSelectionBar) | ✓ | — |
| TASK-04 | Annotation strings catalog (en and it) | ✓ | — |
| TASK-05 | Icon names highlight and note | ✓ | — |
| TASK-06 | style.css: selection-bar, compact sheet, annotation-toast (additive) | ✓ | — |
| TASK-07 | Contract pinning tests: capture of a merge, conflicts, session drain | ✓ | — |

### Wave 2 — Engine events and the two components

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-08 | engine.ts: Selection.rect, annotation target, contextmenu hit-test, relayout re-report | ✓ | TASK-03 |
| TASK-09 | SelectionBar.svelte component | ✓ | TASK-03, TASK-04, TASK-05 |
| TASK-10 | NoteSheet.svelte and Sheet.svelte compact and lightDismiss props | ✓ | TASK-04, TASK-05 |

### Wave 3 — Engine measurement and App pending-change refactor

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-11 | engine.ts: measureSpans, unionRange, replaceMarks | ✓ | TASK-01, TASK-08 |
| TASK-12 | App.svelte: pending change replaces removal; shared delete path; 6 s | ✓ | TASK-02, TASK-08 |

### Wave 4 — App.svelte: Selection bar, keys, Remove, e2e helper and migration (serial)

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-13 | App.svelte: Selection bar, tap and right-click on highlights, H and Escape keys, Remove; e2e helper and migration of the 9 call sites | — | TASK-03, TASK-04, TASK-06, TASK-09, TASK-12 |

### Wave 5 — App.svelte: overlap merge (serial)

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-14 | App.svelte: overlap merge in highlight(), Highlights merged toast, refusals | — | TASK-01, TASK-11, TASK-13 |

### Wave 6 — App.svelte: note sheet (serial)

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-15 | App.svelte: note sheet, Add note, Edit note, N key, saveNote and flush on close | — | TASK-10, TASK-14 |

### Wave 7 — New e2e flows and design bible

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-16 | e2e annotation-bar.spec: bar, keys, right-click, note sheet, latency, hostile text | ✓ | TASK-15 |
| TASK-17 | e2e annotation-merge.spec: merge flows, refusals, Undo, commit triggers | ✓ | TASK-15 |
| TASK-18 | e2e reader-input: Remove and Undo flows through the bar and book map | ✓ | TASK-15 |
| TASK-19 | Design bible: section 6.4 and section 12 item 7 as built | ✓ | TASK-15 |

### Wave 8 — Verification

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-20 | Verification run and report | — | TASK-16, TASK-17, TASK-18, TASK-19 |

---

## 4. Tasks

### TASK-01 — Pure module highlight-merge (planHighlight, finishMerge, HIGHLIGHT_LIMITS)

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-23, FR-24, FR-25, FR-26, FR-27, FR-28, FR-31, FR-32, FR-33 (reasons), NFR-02, NFR-05, NFR-12
**Files in scope**: `src/lib/highlight-merge.ts` (new), `src/lib/highlight-merge.test.ts` (new). Read-only: `src/lib/model.ts`, `src/lib/sync/journal.ts`.
**Agent**: typescript-engineer
**Tech context**: Pure TypeScript domain module, interval closure over integer text spans; contract in spec §5.1 A

**Description**:
Implement the pure merge rule exactly as the spec §5.1 A contract: `HIGHLIGHT_LIMITS`, `TextSpan`, `MergeCandidate`, `HighlightPlanInput`, `HighlightPlan`, `MergeRefusal`, `planHighlight` (closure by overlap or touch, `contained` only when the closure holds exactly one highlight, document-order members, survivor = earliest `Date.parse(createdAt)` with NaN last and lowest-ID tie-break, notes joined with a blank line, conflict check before the note cap) and `finishMerge` (cap checks, `text-too-long` reported before `range-too-long`, nothing truncated). Imports only `./model` types (NFR-12). Out of scope: engine measurement, App wiring.

**Test to write first** (TDD):
```
Table-driven cases with literal spans and an `hl(id, createdAt, note)` factory:
- selection 10..20, candidates 0..9 and 21..30 -> {kind:'create'}; candidate 0..10 or 20..30 or 0..12 -> merge with that one member.
- selection inside candidate 0..30 or equal to it -> {kind:'contained', target}; selection inside A that touches B -> merge(A,B).
- selection 10..12, A 0..10, B 12..20, C 20..25, D 26..30 -> members A,B,C (D stays out); result independent of candidate order.
- survivor: createdAt later in doc but earliest in time wins; equal times -> lowest id ('B' before 'a'); '2026-12-08' equals '2026-12-08T00:00:00.000Z'; unparseable sorts last.
- notes "A" and "B" with a blank-note member between -> "A\n\nB"; no non-blank note -> ''.
- conflicted id in closure -> refused/conflict even when the note would also be over cap; conflicted id outside closure -> no refusal.
- note of exactly 200000 UTF-16 units passes, 200001 -> refused/note-too-long; two 100000 notes (200002 with separator) refused.
- finishMerge: text 200000 passes, 200001 -> refused/text-too-long; cfi 8192 passes, 8193 -> refused/range-too-long.
- seeded property test, >= 200 random merges of 2..6 highlights: every non-blank input note appears verbatim, in document order.
- 2000 candidates (300 chained) plan in <= 50 ms.
- limits mirror: HIGHLIGHT_LIMITS values accepted/rejected by journal.ts validValue at limit and limit+1 for cfi, text, note.
- boundary: file-reading assertion that highlight-merge.ts imports only ./model (no svelte, @tauri-apps, foliate, sqlite).
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Case table above passes, including the seeded property test and the 50 ms bound (run in isolation)
- [ ] `HIGHLIGHT_LIMITS` mirror test ties the constants to `journal.ts validValue`
- [ ] Branch coverage reported as unmeasured if no coverage provider exists (OQ-19); never reported as passed

---

### TASK-02 — Pure module annotation-pending (pending removal or merge)

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-19, FR-20, FR-21, FR-29, FR-30, NFR-06, NFR-12
**Files in scope**: `src/lib/annotation-pending.ts` (new), `src/lib/annotation-pending.test.ts` (new)
**Agent**: typescript-engineer
**Tech context**: Pure TypeScript, immutable list transforms; contract in spec §5.1 B

**Description**:
Implement `PendingAnnotationChange` (removal or merge), `shownHighlights`, `committedHighlights` (same function) and `heldIds`. The survivor keeps its array position; no input is mutated. Imports only `./model` types.

**Test to write first** (TDD):
```
- shownHighlights(list, null) deep-equals list and is a new array.
- removal of id 'b' from [a,b,c] -> [a,c]; removal of an id absent from the list -> list unchanged, no throw.
- merge {before:[a,b,c], after:a'} on [a,x,b,c] -> [a',x]; a before id not in list ignored; survivor never duplicated; frozen inputs not mutated.
- committedHighlights(list,p) deep-equals shownHighlights(list,p) for null, removal and merge.
- heldIds: null -> empty; removal -> {removed.id}; merge of three -> all three before ids.
- Undo equivalence: the original list is untouched by shownHighlights, so applying no commit is the identity.
- boundary: file-reading assertion that the module imports only ./model.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] All cases pass
- [ ] No input is mutated (frozen-input test)

---

### TASK-03 — Pure module selection-bar-placement (placeSelectionBar)

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-05, NFR-12
**Files in scope**: `src/lib/selection-bar-placement.ts` (new), `src/lib/selection-bar-placement.test.ts` (new)
**Agent**: typescript-engineer
**Tech context**: Pure TypeScript geometry; contract in spec §5.1 C; exports AnchorRect and BarPlacement

**Description**:
Implement `placeSelectionBar(anchor, bar, viewport, pointer)` and export `AnchorRect` and `BarPlacement`: coarse pointer below, fine pointer above, 8 px gap, flip when the preferred side lacks room inside the safe-area-reduced viewport, otherwise the side with more room and a clamp, horizontal centring clamped to the viewport. Imports nothing from Svelte or the engine.

**Test to write first** (TDD):
```
Viewports 390x844 and 1280x800, bar {232,64}:
- coarse, anchor mid-page -> side 'below', bar.top - anchor.bottom = 8.
- fine, anchor mid-page -> side 'above', anchor.top - (bar.top+64) = 8.
- fine with anchor.top = 20 -> flips to 'below'; coarse with anchor ending 20 px from the bottom -> flips to 'above'; flipped bar does not intersect the anchor.
- insetTop 47, insetBottom 34 -> bar inside the inset viewport.
- anchor filling the viewport -> side with more room, bar clamped inside, the only case allowed to intersect.
- anchor at far left/right -> left clamped to 0 / width - bar.width; bar wider than viewport -> left 0, never negative.
- zero-size, out-of-viewport and tall multi-line anchors return finite numbers; same input gives same output.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] All placement cases pass
- [ ] Module has no import other than types

---

### TASK-04 — Annotation strings catalog (en and it)

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-35, NFR-10
**Files in scope**: `src/lib/strings.ts`, `src/lib/strings.test.ts`
**Agent**: typescript-engineer
**Tech context**: Typed string catalog in the SETTINGS_CATALOG style; keys and copy in spec §5.1 G

**Description**:
Add `AnnotationStrings`, `ANNOTATION_CATALOG: Record<UiLanguage, AnnotationStrings>` and `annotationStrings` with the keys and English/Italian copy of spec §5.1 G, including `notMerged` for the four refusal reasons. `MergeRefusal` is declared locally as a string-literal union in `strings.ts` or imported as a type from `highlight-merge.ts` only if TASK-01 is merged; prefer the local union to keep wave 1 disjoint. Older inline reader strings are not moved.

**Test to write first** (TDD):
```
- keyDifference(en, it) of the annotation catalogs is empty, including the four notMerged keys.
- no value contains '<', '>', 'TODO' or is empty.
- en values 'Highlight','Add note','Edit note','Remove','Highlight removed','Highlights merged','Undo','Done','Annotation' equal the bible wording; annotationStrings equals ANNOTATION_CATALOG.en while UI_LANGUAGE is 'en'.
- every it value differs from its en value except a listed allow-list.
- highlight, addNote and remove are pairwise different.
- the four notMerged strings contain no placeholder, path, id or note content.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Existing strings.test.ts checks still pass
- [ ] Catalog parity en/it holds with zero differing keys

---

### TASK-05 — Icon names highlight and note

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-02, FR-06, FR-36
**Files in scope**: `src/Icon.svelte`, `src/Icon.test.ts`
**Agent**: ui-designer
**Tech context**: Svelte 5 SVG icon set, closed IconName union; page-serif a on tint with underline (highlight), quill over dotted underline (note); bible §5 icon, §8.2 E-ink 2 px solid stroke

**Description**:
Add `highlight` and `note` to the closed `IconName` union and render them with `currentColor` strokes, `aria-hidden`, no hard-coded colour; the E-ink variant is the underline only on a 2 px solid stroke. `trash` is reused for Remove and is unchanged.

**Test to write first** (TDD):
```
- Icon.test.ts: for each of 'highlight' and 'note' the compiled/rendered markup is an <svg> with aria-hidden, a currentColor stroke and no '#' colour literal; 'trash' still renders.
- an unknown name is a type error (verified by npm run check).
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Icon tests pass; npm run check green
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-06 — style.css: selection-bar, compact sheet, annotation-toast (additive)

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-06, FR-14, FR-36, NFR-03, NFR-04
**Files in scope**: `src/style.css`, `src/lib/annotation-style.test.ts` (new, file-reading test)
**Agent**: ui-designer
**Tech context**: Plain CSS on bible tokens: chrome surfaces, space.2, 48 px targets, Paper/Night/E-ink, reduced motion; Toast card values of bible §6.7

**Description**:
Add `.selection-bar` (chrome tokens only, 48 px action targets, 8 px gap, E-ink 2 px solid stroke and instant inversion, reduced-motion at 0), a `.sheet.compact` modifier that keeps the §6.3.1 placement (bottom below 600 px, side at 600 px and wider) with content-fit height, and `.annotation-toast` carrying the existing removal-toast rules. Keep `.selection` and `.removal-toast` untouched here: TASK-13 and TASK-12 remove or rename them with their markup. Mark the surface/edge token for the bar and the compact side sheet with `<!-- CANON GAP -->`-style CSS comments (OQ-14, OQ-15).

**Test to write first** (TDD):
```
File-reading test over src/style.css:
- the blocks .selection-bar, .sheet.compact and .annotation-toast exist.
- inside those blocks there is no hex colour, rgb( or hsl( literal; every colour is var(--...).
- .selection-bar button rules declare min-width and min-height of 48px (token) and a gap of var(--space-2) equivalent.
- an E-ink selector and a prefers-reduced-motion rule cover .selection-bar.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Style test passes; npm run check and npm run build green
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-07 — Contract pinning tests: capture of a merge, conflicts, session drain

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-21, FR-28, FR-30, FR-31, FR-32, NFR-05, NFR-06, NFR-07
**Files in scope**: `src/lib/sync/persistent.test.ts`, `src/lib/sync/annotation-review.test.ts`, `src/lib/reader-session.test.ts` (or the closest ReaderSession test file). Test files only; no source change.
**Agent**: typescript-engineer
**Tech context**: Vitest characterization tests of existing sync capture, annotation-review and ReaderSession behaviour

**Description**:
Pin the existing behaviour the merge relies on (spec §4.0 item 1, §7.1). These tests are characterization tests: they pass on the current code and fail if a later task breaks the contract; a failing run means the spec assumption is wrong and must be escalated before wave 3.

**Test to write first** (TDD):
```
- persistent.test.ts: state where observed highlight A is replaced by a survivor with new cfi/text/offset/note (same id, createdAt) and observed B, C are gone -> exactly one highlight op for A and one tombstone (value null) each for B and C, none for unchanged highlights; an absorbed id not in doc.observed -> no tombstone; the unchanged pre-merge state -> no operation; a survivor with note 200000, text 200000, cfi 8192 passes validValue.
- annotation-review.test.ts: a book with a highlight having two current heads -> conflictedHighlights contains its id; after one head remains -> empty. (Run in isolation; known flaky under load.)
- reader-session test: two enqueueState calls (note save then commit) are written in capture order and the lease is released only after both settle; an enqueueState after close never writes into a new session.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] All pinned cases pass on current main
- [ ] No source file outside the three test files is modified

---

### TASK-08 — engine.ts: Selection.rect, annotation target, contextmenu hit-test, relayout re-report

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-03
**Spec refs**: FR-02, FR-03, FR-04, FR-38
**Files in scope**: `src/lib/engine.ts`, `src/lib/engine.test.ts`, and in `src/App.svelte` ONLY the `annotation` event handler line (adapt it to the `{cfi, rect}` payload, keep the existing `panel = 'highlights'` behaviour until TASK-13)
**Agent**: typescript-engineer
**Tech context**: foliate-js wrapper; DOM events in section documents; contract in spec §5.1 D, §5.3. Import AnchorRect from selection-bar-placement

**Description**:
Add `rect: AnchorRect` to `Selection` (bounding box of `range.getClientRects()` in window coordinates, offset by the frame rect as `tap()` does), widen `EngineEvents.annotation` to `(target: AnnotationTarget)`, add the `contextmenu` listener in `bindDocument` using `overlayer.hitTest(e)` (preventDefault and emit only on a hit), and re-report the current selection after `applyGeometry()`. Update every `EngineEvents` literal in `engine.test.ts`. The tap, `pressedOnSelection` and swipe code is not edited. Both the engine change and its single App consumer land in one commit (breaking internal contract, spec §5.2).

**Test to write first** (TDD):
```
- show-annotation from the fake view -> events.annotation called with {cfi, rect} and finite top/left/bottom/right.
- contextmenu where hitTest returns a value -> preventDefault once and annotation({cfi, rect}); hitTest null -> no preventDefault, no emit.
- settled selection -> select with rect = bounding box of all getClientRects; collapsed or whitespace-only -> select(null).
- after applyGeometry the current selection is re-reported with a fresh rect, or select(null) when gone.
- existing pressedOnSelection, tap-zone and swipe tests pass unchanged; a drag near a page edge emits no turned event.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Engine tests pass; npm run check green (all EngineEvents literals updated)
- [ ] No change to the tap, pressedOnSelection or swipe logic
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-09 — SelectionBar.svelte component

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-03, TASK-04, TASK-05
**Spec refs**: FR-02, FR-03, FR-06, FR-13, FR-36, NFR-03, NFR-04
**Files in scope**: `src/SelectionBar.svelte` (new), `src/SelectionBar.test.ts` (new, svelte compile-level test)
**Agent**: ui-designer
**Tech context**: Svelte 5 component, role=toolbar of Icon buttons, bible §6.4 and §5.1; contract in spec §5.1 E

**Description**:
Build the bar: `role="toolbar"`, `aria-label={strings.barLabel}`, `aria-orientation="horizontal"`, class `selection-bar`, one `icon-button` per action in the order given by `actions`, each with an accessible name and a `title` tooltip only on a fine pointer, `onpointerdown` calling `preventDefault` so it never takes the selection. Position comes from `placeSelectionBar` measured in the component. The action union is `highlight | add-note | edit-note | remove`; there is no export-quote value (FR-13). The component presents and reports only. Vitest has no DOM, so the test compiles the component with `svelte/compiler` and asserts the structure; behaviour is covered end to end in TASK-16.

**Test to write first** (TDD):
```
- compiling SelectionBar.svelte succeeds with no warnings.
- source/markup assertions: role="toolbar", aria-label bound to strings.barLabel, a button per action with aria-label from the catalog, onpointerdown handler preventing default, no 'export' or 'Export quote' string, no hard-coded colour or px literal other than via classes.
- the SelectionBarAction type has exactly the four members.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Component test passes; npm run check green
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-10 — NoteSheet.svelte and Sheet.svelte compact and lightDismiss props

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-04, TASK-05
**Spec refs**: FR-14, FR-15, FR-16, FR-17, FR-18, NFR-04, NFR-08
**Files in scope**: `src/NoteSheet.svelte` (new), `src/Sheet.svelte`, `src/NoteSheet.test.ts` (new, svelte compile-level test)
**Agent**: ui-designer
**Tech context**: Svelte 5 dialog-based Sheet; 500 ms trailing-throttle coalescing; contract in spec §5.1 F; bible §6.3.1 and §6.4

**Description**:
Extend `Sheet` with additive `compact` and `lightDismiss` props (defaults false; Appearance and Export sheets unchanged). Build `NoteSheet` with a labelled textarea (`maxlength="200000"`, name from `strings.noteLabel`), a `Done` button, a local draft, a trailing 500 ms save (`onsave(note)` carrying the newest draft, at most twice a second), and `export function flush()` (idempotent, saves only when the draft differs from the last save). Done, Escape, Back, the close icon and a backdrop tap call `flush()` then `onclose()`; the timer is cleared in teardown after a final flush. The component does not normalize whitespace: `saveNote` in App does (FR-17). Compile-level tests only; behaviour in TASK-16.

**Test to write first** (TDD):
```
- compiling both components succeeds with no warnings; Sheet props compact and lightDismiss are optional with default false (existing Sheet callers still type-check).
- NoteSheet markup: <textarea> with maxlength="200000" and a label bound to strings.noteLabel; a Done button bound to strings.done; the module exports flush.
- the 500 ms throttle timing cannot run without a DOM and is asserted in TASK-16 with page.clock.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Component tests pass; npm run check green; existing Sheet users (Appearance, Export) unchanged
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-11 — engine.ts: measureSpans, unionRange, replaceMarks

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-01, TASK-08
**Spec refs**: FR-23, FR-24, FR-25, FR-26, NFR-02
**Files in scope**: `src/lib/engine.ts`, `src/lib/engine.test.ts`
**Agent**: typescript-engineer
**Tech context**: foliate-js epubcfi and live DOM ranges; text spans in characters of the section body; contract in spec §5.1 D and §4.0 item 2

**Description**:
Add `measureSpans(section, cfis)` (unresolvable, other-section or throwing CFIs are left out of the map, nothing throws; spans are `{start, end}` in characters of the section body text, end untrimmed), `unionRange(section, cfis)` (earliest start to latest end via `compareBoundaryPoints`, returns `UnionRange {cfi, text trimmed, offset}`; rejects with a generic `Error` that does not echo the CFI), and `replaceMarks(before, after)` (awaits every deletion of `before` marks by cfi before drawing `after`, so an `after` mark with the same cfi is not erased; rejects when a deletion rejects). Types `TextSpan` and `UnionRange` come from `highlight-merge.ts`.

**Test to write first** (TDD):
```
- measureSpans: a CFI that does not resolve, belongs to another section, is empty, 10000 chars or unbalanced is absent from the map and does not throw; resolved CFIs give start <= end.
- unionRange: two CFIs in reverse order return the same value as forward order; section not loaded -> rejects with Error; unresolvable CFI -> rejects and the message does not contain the CFI.
- replaceMarks: fake overlayer whose deleteAnnotation resolves after a delay; after-marks are drawn only after every before deletion resolved, including after[0].cfi === before[0].cfi; a rejecting deletion rejects replaceMarks.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Engine tests pass; npm run check green
- [ ] No existing engine behaviour changed

---

### TASK-12 — App.svelte: pending change replaces removal; shared delete path; 6 s

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-02, TASK-08
**Spec refs**: FR-19, FR-20, FR-21, FR-22, FR-34, NFR-06, NFR-07
**Files in scope**: `src/App.svelte`, `src/style.css` (rename `.removal-toast` to `.annotation-toast` use only), `e2e/reader-input.spec.ts` (only the removal tests: align the wait with 6 s)
**Agent**: typescript-engineer
**Tech context**: Svelte 5 composition root; deferred commit; state transfer from `removal: Highlight | null` to `pending: PendingAnnotationChange | null`; spec §4.3 step 3 and §5.1 H. Serial App.svelte task

**Description**:
Replace the `removal` slot with `pending`, `commitRemoval`/`undoRemoval` with `commitPending`/`undoPending` at every call site (toast timer 6000 ms, `turned`, `stopReader`, `exportNote`, `pagehide`, `visibilitychange`), derive `shownHighlights` for the page and the book map (`BookMap` itself unchanged), keep `deleteHighlight` as the single delete path (commit pending first, assign `pending` synchronously before awaiting `engine.remove`), and use `.annotation-toast`. `undoPending` for a removal runs `engine.add(removed)` and never calls `persist()`. Behaviour is unchanged for the user (pure refactor of the removal path) and must keep the existing removal e2e tests green. Does not add the bar, merge or note sheet.

**Test to write first** (TDD):
```
Existing e2e removal tests in e2e/reader-input.spec.ts (Delete from the book map -> toast 'Highlight removed' with Undo; Undo restores id, range and note and the IndexedDB save counter does not move; after 6 s the toast is gone and the highlight is gone after reload) are first updated to wait 6 s and to assert the save counter unchanged while the toast shows, and fail (or are asserted red on the counter) until the refactor routes through pending; then pass after.
- add assertion: a second Delete while a toast is pending commits the first once and shows one toast.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] reader-input removal tests pass (Chromium)
- [ ] No reference to `removal`, `commitRemoval` or `undoRemoval` remains in App.svelte
- [ ] npm run check green
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-13 — App.svelte: Selection bar, tap and right-click on highlights, H and Escape keys, Remove; e2e helper and migration of the 9 call sites

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: no
**Depends on**: TASK-03, TASK-04, TASK-06, TASK-09, TASK-12
**Spec refs**: FR-01, FR-02, FR-03, FR-04, FR-05, FR-07, FR-10, FR-12, FR-13, FR-19, FR-22, FR-37, NFR-11
**Files in scope**: `src/App.svelte`, `src/style.css` (remove `.selection` only), `e2e/support/annotation.ts` (new), `e2e/reader.spec.ts`, `e2e/reader-input.spec.ts`, `e2e/accessibility.spec.ts`, `scripts/annotation-copy.test.mjs` (new, node --test)
**Agent**: typescript-engineer
**Tech context**: Svelte 5 composition root; replaces the floating button; bar target state barHighlight; spec §4.3 steps 1-2, §5.1 H; Playwright helper pinned to getByRole('toolbar', {name: 'Annotation'}). Serial App.svelte task

**Description**:
In ONE commit so the suite is never red: (1) remove the `.selection` button from App.svelte and its CSS; render `SelectionBar` while `selection !== null` or `barHighlight !== null`, with actions `[highlight]` for a selection and `[remove]` for a highlight (the `add-note` and `edit-note` actions are added to both lists by TASK-15, so no inert button ever ships); (2) the engine `annotation` event sets `barHighlight` (ignored when the cfi is not in `shownHighlights`) and no longer opens the highlights panel; `controlsOpen` includes the highlight target so a tap on the page closes the bar; (3) `highlight('mark')` creates the plain highlight, clears the selection, focuses `section.reader`, no toast, and keeps the restore-by-rehighlight rule (OQ-07); merge planning is added in TASK-14; (4) the bar shows `Highlight` and `Remove` only until TASK-15; (5) `key()` handles `h`/`H` (no Ctrl, Meta, Alt, no `isComposing`, no `repeat`, outside input/textarea/select, only while a bar target exists) and `Escape` through `goBack` order (note sheet, bar, export, panel, controls, close book); `e`/`E` is not handled; (6) `Remove` calls the shared `deleteHighlight`; (7) new `e2e/support/annotation.ts` with `highlightSelection(page)`, `selectionBar(page)`, `selectRange`, `tapHighlight`, `rightClickHighlight`, `readNote`, and the 9 literal "Highlight selection" call sites migrated (reader 1, reader-input 6, accessibility 2); (8) a node test asserting 0 occurrences of "Highlight selection" in `e2e/` and `src/`.

**Test to write first** (TDD):
```
- scripts/annotation-copy.test.mjs: reading all files under e2e/ and src/ finds 0 occurrences of 'Highlight selection' (fails first: 10 matches).
- migrated e2e: selecting text shows toolbar 'Annotation' with a Highlight button (Add note is added in TASK-15); helper highlightSelection creates a highlight, the bar is gone, focus is on the reader surface, no toast.
- tap on a highlight -> bar with Remove (Edit note or Add note joins in TASK-15), page did not turn; right-click -> same bar; plain text right-click -> no bar and the browser menu is not prevented.
- H on a selection highlights; H on a highlight target just closes the bar; Ctrl+H, Meta+H, Alt+H, composing and held H do nothing; Escape closes the bar and drops the selection without creating a highlight; E does nothing; no 'Export quote' button.
- Remove on a highlight -> 'Highlight removed' toast with Undo; the Remove and the book-map Delete paths produce the same toast text.
- existing accessibility focus test (after highlighting, focus returns to the page) passes with the helper.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Node guard test and the migrated e2e specs pass in Chromium (reader, reader-input, accessibility)
- [ ] Zero "Highlight selection" in e2e/ and src/
- [ ] No Export quote action and E does nothing
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-14 — App.svelte: overlap merge in highlight(), Highlights merged toast, refusals

**Wave**: 5
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: no
**Depends on**: TASK-01, TASK-11, TASK-13
**Spec refs**: FR-23, FR-24, FR-25, FR-26, FR-27, FR-28, FR-29, FR-30, FR-31, FR-32, FR-33, FR-34
**Files in scope**: `src/App.svelte`, `src/style.css` (only if the refusal toast needs a variant)
**Agent**: typescript-engineer
**Tech context**: Svelte 5 composition root; engine.measureSpans/unionRange/replaceMarks + planHighlight/finishMerge + pending; spec §4.2 sequence, §4.3 step 2(b)-(d). Serial App.svelte task

**Description**:
In `highlight(intent)` build candidates from `shownHighlights` in `selection.section`, measure spans with `engine.measureSpans`, call `planHighlight` with the conflict set from `annotationConflicts`, and branch: `create` (as before), `contained` (no change, no toast), `merge` (commit any other pending change first, `unionRange`, `finishMerge`; on `merged` assign `pending = {kind:'merge', before, after}` synchronously then `await engine.replaceMarks(before, [after])` under the session guard, toast `Highlights merged` with `Undo`; on `refused`, show the fixed `notMerged[reason]` notice with no action and change nothing), `refused` (same notice). A rejecting `unionRange` or `replaceMarks` goes through `fail(e)`. `undoPending` for a merge runs `engine.replaceMarks([after], before)` with no `persist()`. A change to a highlight held by a pending change commits it first (Remove, a new merge including the survivor). The restore rule of OQ-07 is kept.

**Test to write first** (TDD):
```
Playwright, Chromium, extending e2e/reader-input.spec.ts via the helper (full flows are TASK-17): one paragraph, highlight "abcdef" then select "def ghi" and press Highlight -> one .highlight spanning "abcdef ghi" and toast 'Highlights merged' with Undo; Undo restores the original single range with the same id; the IndexedDB save counter does not move between action and toast end; after 6 s it is committed and one highlight persists after reload.
- selection identical to or inside an existing highlight creates nothing and shows no toast.
- a seeded note pair reaching 200001 characters is refused with the catalog notMerged['note-too-long'] copy, nothing changes.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] The three e2e cases above pass in Chromium
- [ ] Pending merge commits on pagehide, page turn, export, next removal and book close (via commitPending call sites from TASK-12)
- [ ] npm run check green
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-15 — App.svelte: note sheet, Add note, Edit note, N key, saveNote and flush on close

**Wave**: 6
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: no
**Depends on**: TASK-10, TASK-14
**Spec refs**: FR-08, FR-09, FR-11, FR-14, FR-15, FR-16, FR-17, FR-18, NFR-08
**Files in scope**: `src/App.svelte`
**Agent**: typescript-engineer
**Tech context**: Svelte 5 composition root; NoteSheet wiring, saveNote(id, note), flush ordering in stopReader and pagehide; spec §4.3 step 4, §5.1 H, OQ-12. Serial App.svelte task

**Description**:
Add the `add-note` (selection) and `edit-note` or `add-note` (highlight) actions to the bar's action lists and wire them and the `N` key: `add-note` on a selection runs `highlight('note')` (create or merge, then open the sheet on the survivor, the new highlight or the containing highlight); `edit-note` opens the sheet on that highlight with its note. `saveNote(id, note)` commits a pending change that holds `id`, normalizes a whitespace-only note to `''`, replaces the highlight immutably in `reading.highlights` and calls `persist()` once; opening the sheet or closing it unchanged saves nothing and keeps a pending merge's Undo. `stopReader()` calls `noteSheet?.flush()` first, before `commitPending()` and before `readerSession` is cleared; a second `pagehide` listener flushes before `commitPending`. After close, focus returns to `section.reader`. The book map `editNote` is not routed through the sheet.

**Test to write first** (TDD):
```
Playwright, Chromium (full flows in TASK-16; here the minimal set that proves the wiring):
- select text, Add note -> a dialog with a textarea named 'Note' (focused) and a Done button; the highlight exists; typing 'abc' and advancing page.clock 600 ms persists 'abc' without Done.
- Edit note on a highlight with note 'x' opens prefilled with 'x'; Done with no change leaves the save counter unchanged.
- clear the note or enter only spaces and newlines -> stored note '' and the highlight still renders.
- Escape closes the sheet first, saving; the highlight and bar are unchanged.
- N on a selection creates the highlight and opens the sheet; typing 'h', 'n', 'e' in the textarea enters letters and triggers no action.
- closing the book with an unsaved draft persists the draft.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] The cases above pass in Chromium
- [ ] Pending merge Undo stays available after closing the sheet unchanged and is gone after the first saved change
- [ ] npm run check green
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-16 — e2e annotation-bar.spec: bar, keys, right-click, note sheet, latency, hostile text

**Wave**: 7
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-15
**Spec refs**: FR-02, FR-03, FR-04, FR-05, FR-06, FR-07, FR-08, FR-09, FR-10, FR-11, FR-12, FR-13, FR-14, FR-15, FR-16, FR-17, FR-18, FR-36, FR-38, NFR-01, NFR-03, NFR-04, NFR-08
**Files in scope**: `e2e/annotation-bar.spec.ts` (new); `e2e/support/annotation.ts` (additions only if a helper is missing)
**Agent**: test-writer-fixer
**Tech context**: Playwright Chromium and WebKit, page.clock, mocked native layer; scenarios in spec §7.2 bar, keys and note sheet blocks

**Description**:
Write the Playwright flows of spec §7.2 for the bar, keys, right-click, placement, 48 px targets with 8 px gap, tooltips, key order, no export quote, page-turn safety, bar latency (20 samples, p95 <= 100 ms on Chromium only), note sheet open/prefill/save/close paths (Done, Escape, Back, page tap, backdrop), empty note, 200000 maxlength, focus return, hostile text (`<img onerror>` shows literally and `window.__x` stays undefined), draft flush on book close, pagehide and hidden, and Paper, Night and E-ink rendering. A failing flow that exposes an implementation defect is reported back to the owning App task, not patched here.

**Test to write first** (TDD):
```
Each bullet of spec §7.2 'bar, keys, right-click' and 'Note sheet' is one test with its input and assertion (example: type 10 characters across 1 s with page.clock -> at most 2 trailing saves plus 1 on close and the final stored note is the full text; bar buttons measure >= 48x48 CSS px with an 8 px gap; hostile note renders as literal text and window.__x is undefined).
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] npx playwright test e2e/annotation-bar.spec.ts passes on chromium and webkit (latency test Chromium only)
- [ ] Each spec §7.2 bar and note-sheet bullet maps to a test

---

### TASK-17 — e2e annotation-merge.spec: merge flows, refusals, Undo, commit triggers

**Wave**: 7
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-15
**Spec refs**: FR-23, FR-24, FR-25, FR-26, FR-27, FR-28, FR-29, FR-30, FR-31, FR-32, FR-33, FR-34, NFR-05, NFR-06, NFR-07
**Files in scope**: `e2e/annotation-merge.spec.ts` (new)
**Agent**: test-writer-fixer
**Tech context**: Playwright with seeded stored state and a save counter on the preview IndexedDB write; scenarios in spec §7.2 merge block

**Description**:
Write the merge flows of spec §7.2: overlap, touch and gap (including across an inline element boundary), inside and equal, three-way bridge, notes joined "A\n\nB" with survivor by earliest creation, Undo of a three-way merge, commit at toast end and on pagehide, merge during a pending removal, note sheet over a merge, Remove on a pending survivor, refusals at the note, text and range caps with catalog copy, conflicted highlight (reuse the mock of `materialization-reviews.spec.ts` only if it already serves a two-head journal; otherwise cover FR-32 by unit tests and report the limit, OQ-20), different sections, and an unresolvable legacy CFI left untouched.

**Test to write first** (TDD):
```
Each bullet of spec §7.2 'Merge flows' is one test. Example: highlight 'abcdef', select 'def ghi', Highlight -> exactly one .highlight 'abcdef ghi', one book-map card, toast 'Highlights merged' with Undo, save counter unchanged until the toast ends; Undo -> original highlight back with same id and the counter still unchanged.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] npx playwright test e2e/annotation-merge.spec.ts passes on chromium and webkit
- [ ] FR-32 e2e limit stated in the report if no two-head mock exists

---

### TASK-18 — e2e reader-input: Remove and Undo flows through the bar and book map

**Wave**: 7
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-15
**Spec refs**: FR-19, FR-20, FR-21, FR-22, FR-34, NFR-06, NFR-07
**Files in scope**: `e2e/reader-input.spec.ts`
**Agent**: test-writer-fixer
**Tech context**: Playwright with a save counter; Tauri-mock save-failure case; spec §7.2 Remove and Undo block

**Description**:
Extend the removal tests: bar Remove (toast, counter unchanged, 6 s end, reload), Undo (same id, range, note; no save), commit triggers (page turn, export, second removal, merge, pagehide, book close each commit once), one delete path (map Delete and bar Remove give the same toast, Undo and save count), second removal, focus after Undo from the map (card quote) and from the bar toast (reader surface), restore by re-highlighting, and the save-failure banner with Retry resubmitting a snapshot that contains the removal or merge.

**Test to write first** (TDD):
```
Each bullet of spec §7.2 'Remove and Undo' is one test; example: Remove the highlight with note 'keep me', click Undo within 6 s -> one highlight with the same id and note 'keep me', save counter never moved, after reload exactly one highlight.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] npx playwright test e2e/reader-input.spec.ts --project=chromium passes
- [ ] Each bullet maps to a test

---

### TASK-19 — Design bible: section 6.4 and section 12 item 7 as built

**Wave**: 7
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-15
**Spec refs**: FR-39
**Files in scope**: `docs/canon/ui-design-bible.md`
**Agent**: ui-designer
**Tech context**: Design canon edit; decisions: earliest-created ID kept, refusal at the 200000 and 8192 caps and for unresolved conflicts, `Highlights merged` toast, 6 s toast; resolved canon gaps from spec §6.1 and §8 (OQ-14, OQ-15, OQ-16)

**Description**:
Update bible §6.4 (merge ID rule confirmed, cap and conflict refusals, `Highlights merged` and refusal toast copy, bar placement when neither side has room, note sheet title, compact side sheet at 600 px and wider, bar surface/edge tokens as built) and §12 item 7 (bar, note sheet and merge as built; Layout (Scroll), volume keys, Export quote and keyboard-only highlight start remain not built). Do not change tokens or other sections. Do not touch `docs/` files other than the bible.

**Test to write first** (TDD):
```
Docs check: after the edit, rg 'Proposed, to confirm' on the merge-ID line returns nothing; section 6.4 contains the strings 'Highlights merged', '200000' and '8192'; section 12 item 7 names Export quote and keyboard-only highlight start as not built; npm run test:tooling stays green (it asserts wording in docs/).
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] npm run test:tooling passes after the edit
- [ ] Only docs/canon/ui-design-bible.md is changed

---

### TASK-20 — Verification run and report

**Wave**: 8
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: no
**Depends on**: TASK-16, TASK-17, TASK-18, TASK-19
**Spec refs**: NFR-09, NFR-10, NFR-11, NFR-12 (all FRs end to end)
**Files in scope**: No source change. Records results; may fix only test flakiness in files created by this plan.
**Agent**: test-writer-fixer
**Tech context**: Runs the project verification commands one suite at a time; never in parallel (the annotation-review vitest test and the Rust wall-time test flake under load)

**Description**:
Run the commands of section 6 Verification in order, one at a time, record the observed outcome (pass, fail, unavailable) without claiming a run that did not complete, confirm `git diff --stat` shows nothing under `src-tauri/` and command count 49 (NFR-09), confirm STATUS.yaml is not staged, and report that NFR-12 branch coverage is unmeasured if no coverage provider is installed (OQ-19) and that no device WebView run happened.

**Test to write first** (TDD):
```
Not applicable (verification task). Check: git diff --name-only main... | rg '^src-tauri/' prints nothing; rg -c 'Highlight selection' e2e src prints no match.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Every command listed in section 6 Verification was run and its outcome recorded
- [ ] No file under src-tauri/ changed
- [ ] WebKit and device-WebView limits stated, not claimed as verified

---

## 5. Conformance Rules

1. No task in wave N+1 may start before all tasks in wave N are `[x]`.
2. Any work not in this plan must be added to section 6 before it starts.
3. A task is complete only when all its acceptance criteria are checked.
4. Deviations are logged in section 6 before the deviating work begins.
5. Implementers must not act on assessment findings, tech debt, or code quality issues that are not listed in their task's spec refs and acceptance criteria.
6. Implementers must not modify files outside their task's "Files in scope" list.
7. Nothing under `src-tauri/` is touched. `STATUS.yaml` is untracked and is never staged; status is updated only through `/update-status`.
8. Waves 4 to 6 edit `src/App.svelte` and run strictly in order; no other task may touch `src/App.svelte` in those waves. TASK-08 and TASK-12 edit it in waves 2 and 3, also serially.
9. TASK-13 lands the engine-independent bar, the helper and the migration of all 9 call sites in one commit; the suite must be green at that commit.
10. Run test suites one at a time, never in parallel (the Rust `the_wall_time_budget_*` test and the vitest `annotation-review` test flake under load). Never report a command as passed unless it completed; WebKit in Playwright is not a device WebView and no device or live-provider run is claimed.
11. The agent assigned to a task writes the failing test and the implementation (single-agent TDD). A defect found by an e2e task (wave 7) is returned to the owning App task rather than patched in the e2e task.

---

## 6. Plan Changes

### Verification

Run from the repository root, one command at a time, in this order (TASK-20 owns the run; implementers run the narrow command of their task):

1. `npm run check`
2. Vitest subsets, one at a time:
   - `npx vitest run src/lib/highlight-merge.test.ts`
   - `npx vitest run src/lib/annotation-pending.test.ts`
   - `npx vitest run src/lib/selection-bar-placement.test.ts`
   - `npx vitest run src/lib/strings.test.ts`
   - `npx vitest run src/lib/engine.test.ts`
   - `npx vitest run src/lib/sync/persistent.test.ts`
   - `npx vitest run src/lib/sync/annotation-review.test.ts` (in isolation)
   - `npx vitest run src/Icon.test.ts src/SelectionBar.test.ts src/NoteSheet.test.ts src/lib/annotation-style.test.ts`
3. `npm test` (whole Vitest suite)
4. `npm run build`
5. `npx playwright test e2e/reader.spec.ts e2e/reader-input.spec.ts e2e/accessibility.spec.ts --project=chromium`
6. `npx playwright test e2e/annotation-bar.spec.ts e2e/annotation-merge.spec.ts --project=chromium`, then the same with `--project=webkit`
7. `npm run test:tooling` (includes `scripts/annotation-copy.test.mjs` and the docs wording policy)
8. Checks: `git diff --name-only main... | rg '^src-tauri/'` prints nothing; `rg -n 'Highlight selection' e2e src` prints nothing; `STATUS.yaml` is not staged.

Not run and not claimed: Rust tests (native layer unchanged), device WebView, live provider, branch coverage of `highlight-merge.ts` without a coverage provider.

### Log

<!-- - YYYY-MM-DD | TASK-XX | added/removed/changed | reason | [LP-IMPACT] if applicable -->
- 2026-12-24 | plan | added | Verification block placed in section 6 as the requesting orchestrator asked, since the template's section 6 is otherwise only the change log | —
- 2026-12-24 | TASK-16, TASK-17, TASK-18, TASK-20 | added | Agent `test-writer-fixer` is a deployed specialist for Playwright and verification work; no `general-purpose` assignment is used | —
- 2026-12-24 | TASK-19 | added | No `technical-writer` is deployed; the bible edit is assigned to `ui-designer` (the canon owner) | —
- 2026-12-24 | TASK-19 | changed | Placed in wave 7 beside the e2e tasks (it depends only on TASK-15 decisions) to keep parallelism | —
