# Frontend review: M5 follow-ups, items 2 and 3 (pre-implementation, read-only)

Verdict: APPROVE WITH NOTES. Both items are feasible with CSS, plus at most no markup change. Static analysis only; nothing was run.

## Control inventory
| Control | Location | Markup | Today |
|---|---|---|---|
| checkbox | none in src/*.svelte | - | nothing to change |
| radio "alternative" (per version) | src/AnnotationReview.svelte:115-118 | label wraps input + text, inside li | inline label, one line high |
| radio "alternative" = DELETE | src/AnnotationReview.svelte:133-136 | same | same |
| radio "position" | src/ResumeReview.svelte:90-93 | label wraps input + "Position {cfi}" | same |
| range Text size / Line spacing / Page margin | src/App.svelte:1140-1142 | label (grid, gap .4rem) wraps text + input | excluded from min size (src/style.css:15) |
| textarea "Personal note" | src/App.svelte:1150 | bare, aria-label | min-height 4rem (src/style.css:44) |

SyncSettings.svelte has only text/password inputs and selects (already covered); RemoteCatalog.svelte has no inputs; file inputs are hidden. Both reviews render in the library view (App.svelte:1066 for resume), not in the reader.

## Findings
Important
1. src/style.css:44 - the textarea is already 64px (4rem). Writing "min-height: var(--minima-touch-target)" there would shrink it. Keep 4rem and only add the assertion (or max(4rem, var(--minima-touch-target))).
2. src/AnnotationReview.svelte:115-136, src/ResumeReview.svelte:90-93 - make the whole label the target from style.css: `.review-panel label { display:flex; align-items:center; gap:.4rem; min-height:var(--minima-touch-target); }` and `.review-panel label input[type=radio] { flex:none; }`. The gap replaces the collapsed space; flex:none stops long CFIs squeezing the dot. Do not set width/height/min-* on the input. The radio is not "the whole row" unless the label stretches: flex does this.
3. src/style.css:64-68 - ranges: add `min-height:var(--minima-touch-target)` to `.typography input[type=range]`. No appearance override, so track and thumb keep native size. WebKit centring of the track in the taller box needs a visual check.
4. src/style.css:34-41 - panel bottom is a fixed one-toolbar-row calc; the toolbar (8 buttons, 9 native with "Save to vault") wraps to several rows on phones and is covered. Replace with grid placement, no wrapper element and no JS:
```css
.reader { display:grid; grid-template-columns:minmax(0,1fr); grid-template-rows:auto minmax(0,1fr) auto auto; position:relative; }
.publication { grid-area:1 / 1 / 4 / 2; }
.status { grid-area:4 / 1; }
.reader-top { grid-area:1 / 1; position:static; min-width:0; }
.panel { grid-area:2 / 1; position:static; justify-self:end; width:min(100%,24rem); min-height:0; overflow:auto; }
.reader-tools { grid-area:3 / 1; position:static; }
```
   - position:static must override the shared absolute rule at style.css:30; z-index:3 still applies to grid items. Drop top/bottom/left/right from the three rules; the env(safe-area-inset-bottom) calcs go away because .status already pads for it.
   - Publication area stays (container minus status row), provided it spans rows 1-3 and every in-flow child has an explicit column. minmax(0,1fr) columns stop the nowrap title widening the publication.
   - DOM and tab order are unchanged. The notice wrapper (App.svelte:1104) and .selection stay absolute, so out of flow. A panel implies controls=true (App.svelte:467, 549), so row 1/3 are occupied whenever a panel is open.
   - Do not wrap tools + panel in a new element: e2e/reader-files.spec.ts:322-333 asserts the direct children of .reader, and an always-rendered wrapper breaks it.
5. Edge case to bound: if header + toolbar exceed the area (very short landscape, large text), the 1fr row hits 0, the grid can overflow and the spanning publication would grow. Either accept and state it, or cap `.reader-tools { max-height; overflow:auto }`. The panel's padding/border (34px) also overflows a 0 row.
Suggestion
6. src/style.css:45 - .selection (bottom:7rem) still overlaps a wrapped toolbar. Not a panel, so outside item 3; record it.

## Tests and docs that break or must change
- e2e/accessibility.spec.ts:~128-134 measureControls: `sized` excludes range/radio/checkbox; comment, log line (~336) and file header (lines 10-13) become false. Nothing fails by itself, so the change could ship unasserted. Measure range as an element, radio via `el.closest('label')`.
- Same spec, touch-target test creates no highlight, so no textarea is ever measured. Create one first (reuse the selection step of the walkthrough).
- Radios are not reachable from accessibility.spec (need native mocks): assert label height >= 48 and unchanged radio box in e2e/materialization-reviews.spec.ts, both reviews.
- ":374 a panel ends above a single-row toolbar" and ":358 360x640" keep passing; they do not cover wrapping. Add at 360x640 (and 320 wide): toolbar has >1 row, panel.bottom <= tools.y, panel.y >= header bottom, for all three panels; .publication box identical with controls hidden, shown, and panel open.
- WebKit and Chromium both needed; native "Save to vault" row is not exercised in the browser preview.
- src/ReaderNotices.test.ts: no expected break (token once, no 44px, textarea focus rule). Keep `textarea:focus-visible` in one rule.
- e2e/reader-lifecycle.spec.ts reflow tests depend on publication size; must stay green.
- scripts/docs-policy.test.mjs:635-645: UX-014 must keep "adopted ... 48 CSS px ... every platform" within 80 chars each; it does not assert "not yet covered", so update that clause in docs/Minima-Specification.md:221 by hand, consider an assertion. The "39 commands" at spec:843 and DEVELOPMENT.md:41, and rows 848-849 (read/write_reading_state), become stale with item 1; FU-1/FU-2 in DEVELOPMENT.md:48-49 need closing.
- No docs/canon/ui-design-bible.md (CANON GAP applies).

## What is already good
- One --minima-touch-target token with a test enforcing it.
- Radios already wrapped in labels, so no markup change is needed.
- Layout tests use elementFromPoint and boxes, a sound base to extend.

## Spec Inputs
- AC: no checkboxes exist; scope is 3 radio sites, 3 ranges, 1 textarea.
- AC: radio label height >= 48px and row-wide; radio input box unchanged from baseline.
- AC: range height >= 48px; textarea stays >= 64px (never reduced).
- AC: for each panel, at 360x640 with a wrapped toolbar, panel.bottom <= toolbar.top and panel.top >= header.bottom; CSS only, no JS measurement.
- AC: .publication box is equal with controls hidden, shown, and panel open; no new element child of .reader.
- Decide: behaviour when header + toolbar exceed viewport height.
- Out of scope but record: .selection overlap.
