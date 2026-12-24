# Resume single-position offer and review dialogs: pre-implementation review

## Summary
The existing resume flow is a clean, well-tested pure planner (`src/lib/sync/resume-review.ts`) plus session orchestration, and it deliberately hides the review when ≤1 candidate exists and has no position data beyond device, time and raw CFI. The new feature crosses four contracts at once: the `requiresChoice`/open-flow gate, `ResumeReview` candidate data and parser/session equality, both review components (inline sections → modal dialogs), and the Escape/Back/focus layer stack in `App.svelte`, `SeriesFolder` and `RemoteCatalog`. No native change is expected: `adopt_sync_resume` already copies the selected progress fraction.

## Findings

### Critical (must be designed in, or the feature regresses)

**C1. Single remote position is suppressed in three places, and "remote" is undefined.**
- Where: `src/lib/sync/resume-review.ts:33-39,241-254` (`requiresChoice: candidates.length > 1`); `src/App.svelte:1436-1451` (opens the panel only when `requiresChoice`); pinned by `src/lib/sync/resume-review.test.ts:238-262` and `src/lib/sync/materialization-session.test.ts:1873-1925`. Also `buildResumeReview` (`resume-review.ts:215-239`) iterates every device including `input.localDeviceId`.
- Why: without changing this contract the new offer never appears. A local-device progress head is currently a candidate too, so with `localCfi === null` a naive "one candidate" rule could offer "This device (keep local)" (`ResumeReview.svelte:44-48`) instead of a remote position.
- Fix: define the trigger in the pure module (e.g. `needsReview = candidates.length > 1 || (localCfi === null && remoteCandidates.length === 1)`, or rename `requiresChoice` to describe a single-position offer); decide whether remote candidates exclude `localDeviceId`; update `App.svelte`, all assertions, and `docs/reading-core.md:15-21` (currently says "When more than one usable position exists...").

**C2. "Where in the book" is absent from the review data model.**
- Where: `src/lib/sync/materialization-contract.ts:110-119` candidate has only `deviceId/operationId/deviceHeads/cfi/declaredReadAt`; `src/lib/sync/resume-review.ts:227-237` drops `operation.value.fraction`; `src/ResumeReview.svelte:99-115` renders only device, time and raw CFI.
- Why: journal progress has `fraction` (`src/lib/sync/journal.ts:35-36`; null in v1/legacy records) but no chapter title. Resolving a chapter needs the EPUB body, which `loadResumeReview` deliberately never reads (`src/lib/sync/materialization-session.ts:502-552`, verified at `materialization-session.test.ts:1873-1925`). Copy alone cannot meet the requirement, and adding a body read would break the network-free/no-body review contract.
- Fix: add `fraction: number | null` to `ResumeReview` candidates; parse/validate in `parseResumeReview` (`materialization-contract.ts:602-621`), populate from the head in `buildResumeReview`, preserve in `copyResumeReview`, compare in `sameResumeReview` (`materialization-session.ts:1248-1308`). Derive wording in a pure helper using the existing percent convention (`src/lib/reading-marks.ts:31-33`) with a fallback for null fraction; specify whether the local candidate also shows a fraction. Do not put fraction in `selection` or `AdoptRequest`.

**C3. Turning reviews into dialogs breaks the current layer model and top-layer assumptions.**
- Where: both reviews are inline `<section class="review-panel">` (`src/ResumeReview.svelte:89`, `src/AnnotationReview.svelte:104`) despite `src/style.css:192-204` claiming §6.7. `AnnotationReview` lives inside `RemoteCatalog`'s hidden `.sync-panel` wrapper (`src/App.svelte:1930-1932`; `RemoteCatalog.svelte:110-125,318-319`) and `ResumeReview` inside `SeriesFolder`'s `<dialog>` or the library flow (`src/SeriesFolder.svelte:88-105`; `src/App.svelte:1868-1875,1957-1970`). Escape/Back is split across `App.svelte:1739-1748,1789-1800,1813-1822`, `SeriesFolder.svelte:56-64`, `RemoteCatalog.svelte:157-163`, plus `canOpenDownload` (`App.svelte:275-278`).
- Why: a top-layer modal `<dialog>` remains visible when an ancestor receives `hidden` (e.g. opening Settings sets `syncPanelOpen=false` at `App.svelte:1777` while `RemoteCatalog` keeps annotation state); Escape can be handled twice or missed; focus restoration and `dialog[open]` selectors change. `ResumeReview.onKeydown` (`ResumeReview.svelte:81-85`) also lacks the `pending` guard `AnnotationReview` has (`AnnotationReview.svelte:96-100`).
- Fix: use one dialog contract modeled on `ConfirmDialog.svelte:22-33` / `Sheet.svelte:26-33` (or a shared review-dialog shell): `<dialog>` + `showModal()`, `aria-labelledby` via `$props.id()`, `onclose` invokes cancel once, Escape `stopPropagation`, explicit focus target. Cancel annotation when the sync panel/settings closes or the session dismisses; preserve `RemoteCatalog.back()` and `LibraryLayers`/`goBack()` ordering; keep `canOpenDownload` aware of review dialogs; decide whether Cancel/Escape is allowed while adoption is pending (existing late-cancel tests at `e2e/materialization-reviews.spec.ts:536-575` rely on it).

### Important
**I1. Wording still assumes a local position; "keep local" needs a no-local variant.**
- Where: `src/ResumeReview.svelte:26,44-48,99-106,123-128`; `src/App.svelte:1491-1496`; `src/lib/sync/resume-review.ts:36,252`.
- When `localCfi === null`, "Keep local position", "This device (keep local)" and "Choose where to continue" are false. The second explicit choice must be "Start from the beginning" (opening from the start is already `keepLocalPosition` → `openChosen` → `showBook` with `state.cfi === null`). `nameOf` also starts other devices at "Device 2" (`ResumeReview.svelte:47`), which mislabels the only remote candidate when the local device has none.
- Fix: derive labels from `review.localCfi === null` and candidate count in a pure, tested formatter; settle the "Adopt selected position" jargon audit (`docs/reports/project-recap-2026-12-21.md:18`); render two explicit choices for the single-remote offer with no preselected radio and no auto-adopt.

**I2. Session review identity must cover any new displayed field.**
- Where: `copyResumeReview` (`materialization-session.ts:1248-1264`), `sameResumeReview` (`1266-1308`), `validResumeSelection` (`1310-1331`).
- Adding `fraction` without updating `sameResumeReview` lets a stale review (changed fraction) pass equality as current. Adding it to the selection would needlessly change `AdoptRequest` and native CAS.
- Fix: copy/compare fraction in the review object only; keep `AdoptRequest` unchanged. Add a stale-review fraction-drift test and update contract round-trip/malformed tests (`materialization-contract.test.ts:381-402,804`).

**I3. Local CFI null and absent reading state are collapsed.**
- Where: `materialization-session.ts:533-542` passes `snapshot.expected.state?.cfi ?? null`; `planResumeAdoption` treats genuine absent state with `emptyState` / 225 WPM (`resume-review.ts:339-352`; test `materialization-session.test.ts:2032-2079`).
- The UI cannot distinguish no state row from a state row with `cfi: null`; clarify whether the offer applies to both and preserve the native `expected.state` distinction. Add tests for both shapes.

**I4. Existing e2e locators and focus assertions encode the old inline panel.**
- Where: `e2e/materialization-reviews.spec.ts:247-248,267-271,423-462,494-508,616`; `e2e/library-grid.spec.ts:1336,1471,1491`; `e2e/catalog-conflict.spec.ts:140` covers the adjacent version review; `e2e/settings-appearance.spec.ts:105` checks dialog accessible names; `e2e/accessibility.spec.ts:309-322` checks dialogs.
- Tests use `getByRole('region', { name: 'Resume position review' })`, assert the panel itself is focused with `tabindex=-1`, and query `'Adopt selected position'` / `'Keep local position'`. Dialog conversion changes role, focus target and DOM/layer assertions.
- Fix: update these with the implementation; add dialog-name/focus/Escape/Back tests for both reviews in library, folder and sync panel; keep no-write/no-provider assertions (`requests === []`) for the offer path.

**I5. `AnnotationReview` shares the work and has stale comments.**
- Where: `src/AnnotationReview.svelte:3-5,46-66,104`; `src/ResumeReview.svelte:3-5`; `src/RemoteCatalog.svelte:118-124,302-306`.
- Both CANON GAP comments claim the UI bible is absent; it exists (`docs/canon/ui-design-bible.md`). `AnnotationReview` opens loading in `onMount` and may show a failure without a radio; dialog conversion must preserve loading/failure dismissal and focus return to `[data-annotation]`. `RemoteCatalog.svelte:302-306` has a third inline review (`Review selected version`); state whether the audit scope includes it.
- Fix: convert both requested review components together; remove stale comments; cite the actual rules (the bible has no §6.9; relevant rules are §6.7 Dialog row at line 293, conflict review at 297, and §9.3 at line 390).

**I6. Dialog styling and `SeriesFolder` interplay.**
- Where: `.review-panel` (`src/style.css:192-204,264`), `.confirm-dialog` (`style.css:401-413`), `SeriesFolder.svelte:42-65`, E-ink dialog rules (`e2e/book-actions.spec.ts:367-381`, `settings-appearance.spec.ts:229-245`).
- A nested modal dialog's Escape must stop propagation before `SeriesFolder`'s document listener; decide whether reviews use `.confirm-dialog` tokens or a dedicated class with E-ink border rules. Keep accessible names and scoped `role="status"` outcomes.
- Fix: reuse or extend dialog tokens; add a folder-nested Escape test proving only the topmost layer closes.

### Suggestion
- `ResumeReview.svelte:50-54` formats dates with `toLocaleString` (runtime locale/timezone); move date and position wording into a pure helper and test fixed values to avoid locale-dependent assertions.
- Audit item 9 (`docs/reports/ui-bible-audit-2026-12-20.md:17`) flags technical identifiers in review UI; keep CFIs/UUIDs behind `<details>` and put position/time in the primary choice line.
- `docs/specs/archive/sp-20261213-m4-materialization-spec.md:528,636-644` and `docs/reading-core.md:15-21` encode the old one-position rule; update live docs in the same commit and record the supersession in the new spec.

## What was done well
- `src/lib/sync/resume-review.ts` is a clean pure planner: no platform imports or I/O, no ranking or preselection, CFI syntax matching native rules, complete per-device head facts including unusable heads, and exact-head adoption checks.
- `MaterializationSession` keeps review loading network-free and body-free, holds the mutation lease through settle/capture/snapshot, consumes a review before the first await, revalidates revision/expected/heads, validates the CFI offline with an isolated validator destroyed in `finally`, and preserves committed outcomes when lease release fails.
- No native IPC change is needed for the core feature: `adopt_sync_resume` already copies the selected head's fraction (`src-tauri/src/materialization_store.rs:3885-3887`).

## Verdict
`REQUEST CHANGES` — pre-implementation: revise the short-plan spec/plan to settle C1–C3 (single-offer trigger and remote definition, position data model, dialog/layer contract) and update the old one-position assertions before build.

## Spec Inputs

**Components and files affected**
- `src/lib/sync/resume-review.ts` (offer trigger, candidate fraction, pure position labels), `src/lib/sync/materialization-contract.ts` (`ResumeReview` candidate + parser), `src/lib/sync/materialization-session.ts` (`loadResumeReview`, `confirmResumeAdoption`, `copyResumeReview`, `sameResumeReview`), `src/App.svelte` (`openExisting` gate, start-from-beginning flow, `libraryFlows`, `canOpenDownload`, `escapeInner`, `goBack`, settings/panel close, focus restore), `src/ResumeReview.svelte`, `src/AnnotationReview.svelte`, `src/RemoteCatalog.svelte`, `src/SeriesFolder.svelte`, `src/style.css`, `src/lib/back-stack.ts` only if a new layer flag is needed.
- Docs: `docs/reading-core.md` (Resume from another device), `docs/architecture.md` (review descriptions), `docs/canon/ui-design-bible.md` (review dialog anatomy and the §6.9 reference), `docs/sync.md` if resume wording changes.
- Tests: `src/lib/sync/resume-review.test.ts`, `materialization-session.test.ts`, `materialization-contract.test.ts`, `e2e/materialization-reviews.spec.ts`, `e2e/library-grid.spec.ts`, the dialog checks in `e2e/library-layers.spec.ts`, `e2e/accessibility.spec.ts`, `e2e/settings-appearance.spec.ts`; add new e2e for the single-offer and dialog behavior. No native file change expected.

**Patterns to follow (and anti-patterns to avoid)**
- Follow: pure planner + injected ports (`resume-review.ts`, `materialization-session.ts`); `ConfirmDialog.svelte`/`Sheet.svelte`/`SeriesFolder.svelte` modal dialog pattern (`showModal`, `$props.id()`, `onclose` cancel, keydown `stopPropagation`, focus restored after `tick()`); `RemoteCatalog.back()` plus `LibraryLayers`/`goBack()` topmost rules; `reasonMessage` fixed copy and no raw error/SQL/path logging; no preselection, no auto-adopt, unchanged `expected`/exact-head CAS.
- Avoid: computing offer eligibility in Svelte; a second dialog/Escape listener or DOM-order `querySelector('dialog[open]')`; leaving `requiresChoice` semantics implicit; reading EPUB bytes or contacting providers to name a chapter; adding candidate fields without parser/copy/equality updates; showing "Keep local position" when there is no local CFI.

**Integration constraints (existing APIs, data models, event contracts)**
- `ResumeReviewResult = {review, deviceHeads, keepLocal, requiresChoice}` (`resume-review.ts:33-39`) is consumed by `App.svelte:1447`, tests and docs. `ResumeReview` carries `localDeviceId`, `localCfi` and candidates; `localCfi` comes from `snapshot.expected.state?.cfi ?? null` (`materialization-session.ts:533-542`), while `expected.state === null` differs from state-with-null-cfi for the 225 WPM default and state preservation.
- Keep `AdoptRequest` (`bookId, revision, expected, leaseId, deviceId, progressId, deviceHeads, cfi`) and native CAS unchanged; only CFI and fraction change and later capture parents the local observed progress head (`planResumeAdoption` / `staging.laterCaptureParent`). Keep `isValidCfiSyntax` + engine `LocatorValidator.resolveLocator` + exact resolution equality (`materialization-session.ts:645-682`). `loadResumeReview` uses `gate.acquire(bookId,'mutation',leases)`, settles catalog/capture, reads one snapshot and never body/provider.
- Journal progress has `fraction` only in v2 (`journal.ts:35-36`); `parseStoredFraction` (`materialization-contract.ts:408-412`) accepts 0..1 at three decimals; native `adopt_sync_resume` already copies/removes fraction. `ResumeReview` is TS-generated (no native producer); `decodeResumeReview` is contract-tested only.
- Layer contract: `LibraryLayers.inner` includes `resume !== null` (`App.svelte:1752-1758`); `escapeInner` order is bookMenu → lifecyclePlan → resume (`1739-1748`); `goBack` follows the same; `SeriesFolder` intercepts document Escape (`SeriesFolder.svelte:56-64`); `RemoteCatalog.back()` handles annotation → version review → close (`RemoteCatalog.svelte:157-163`); `canOpenDownload` excludes `dialog[open]:not(.series-folder), .review-panel` (`App.svelte:275-278`).
- Review copy is hard-coded English; `src/lib/strings.ts` exists for newer strings with `UI_LANGUAGE='en'`. Full Italian UI is out of scope; decide whether new copy uses the catalog or stays English, while keeping `strings.test.ts` parity if changed.

**Tech debt that blocks or complicates the feature**
- `requiresChoice`/`keepLocal` names, `docs/reading-core.md:15-21`, `resume-review.test.ts:238` and `materialization-session.test.ts:1873` lock in the old "only >1" rule.
- Journal progress lacks a chapter label; v1/legacy records have null fraction, so the "where" fallback must be defined.
- Inline `.review-panel` CSS and stale CANON GAP comments; `AnnotationReview` mounted in a persistently mounted hidden `RemoteCatalog`; `ResumeReview` inside `SeriesFolder`'s dialog; missing pending guard in `ResumeReview` Escape; `nameOf` numbering bug; locale-dependent `when()`.
- `App.svelte` is 2084 lines and already holds library flows, layer switches and focus restoration; avoid adding a second review path or extra dialog booleans beyond the minimal gate. Hidden sync panel retention conflicts with top-layer dialogs unless annotation/review is explicitly cancelled on layer change.

**Test coverage baseline**
- Vitest: `resume-review.test.ts` (634 lines, 22 test entries) covers candidate/head facts, no ranking/preselection, zero/one `requiresChoice` false, range CFI, CFI syntax, adoption/fraction/refusal matrix and purity. `materialization-session.test.ts` (2879 lines; 12 resume-block tests from ~1859) covers network-free/body-free load, pending/removed, exact CFI resolution + destroy before lease release, unchanged/no staging, absent-state 225, fraction retention, late flow cancellation, invalid/unavailable/mismatched locators, reader busy/contention, keep-local/cancel/dismiss writes and preview unavailable. `materialization-contract.test.ts` (974 lines, 29 entries) round-trips `ResumeReview` and rejects malformed `declaredReadAt`/structure.
- Playwright: `e2e/materialization-reviews.spec.ts` (667 lines, 20 test entries; resume tests ~423-616) covers multi-candidate review, radio row targets, point/range/fixed adoption, local keep, refusal/error/late validation and single local position opening without a panel; `e2e/library-grid.spec.ts:1336,1468-1493` covers a review raised inside a series folder; `e2e/catalog-conflict.spec.ts:140` covers the separate version review.
- Gaps to fill: single remote offer with local `cfi: null`, local-head-only and local+remote journal cases, zero-candidate local start, "start from the beginning" wording, fraction position text and null-fraction fallback, fraction stale review, dialog modality/accessible name/focus/Escape/Back across library/folder/sync panel, annotation dialog, and no-provider/no-write assertions on the new path. No Svelte/Vitest component tests for review components; no native tests needed if `AdoptRequest` stays unchanged.
