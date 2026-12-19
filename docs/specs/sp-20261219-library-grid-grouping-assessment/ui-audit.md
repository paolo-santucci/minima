# TASK-18 UI conformance audit (2026-12-19)

**Verdict:** passes. 0 Critical and 0 High findings open. One High finding was found and fixed.

## Screens screenshotted

Grid, View sheet and folder screen in Paper, Night and E-ink (9 pairs), 390x844, native mock, Chromium.
Screenshots: `/tmp/claude-1000/s/293342560624/scratchpad/t18/h/out/` (temporary; folder images show the fixed state).

## Mockups opened and compared

- `library-grouped-{paper,night,eink}.png`
- `library-view-sheet-{paper,night,eink}.png`
- `series-folder-{paper,night,eink}.png`
- `library-paper.png` (typographic cover only)

Wiki pages followed: `README.md`, `calm-technology.md`, `wcag-22.md`, `eink-displays.md`, `fitts-law.md`.

## Findings

| Severity | Screen (appearances) | Finding | file:line | Status |
|---|---|---|---|---|
| Critical | none | | | |
| High | Folder (all 3) | Each book showed the author line as well as `Book N · year`; bible §6.6 says the caption replaces the author | `src/BookCard.svelte:140`, `src/SeriesFolder.svelte:73` | Fixed |
| Medium | Grid (all 3) | The typographic cover breaks "Middlemarch" as "Middlemarc / h" | `src/BookCover.svelte:25-26` | Open (outside the task's files) |
| Low | Grid and sheet (all 3) | Side margin 16 px against about 20 px in the mockups | `src/style.css:32`, `:181` | Open |
| Low | Grid (all 3) | `View` label looks larger than in the mockup (about 16 px against 14 px) | `src/style.css:149` | Open |
| Low | Grid (all 3) | Headings compute to 15.2 px against the bible's 15 px | `src/style.css:150`, `:153` | Open |
| Low | Folder (all 3) | Subtitle sits closer to the title than in the mockup | `src/style.css:177-178` | Open |
| Low | Folder (E-ink) | A black edge frames the whole screen, absent from the mockup; spec EC-30 requires it | `src/style.css:166` | Open (owner's call) |

Not counted as findings: muted group headings (bible §6.6 says `page.ink-muted`; the mockup uses full ink), the semibold chosen radio label (spec requirement), and the excluded cloud marks, progress, gear and mockup footnote.

## Files changed

- `src/BookCard.svelte`: the folder caption replaces the author line.
- `src/SeriesFolder.svelte`: a book with no known position or year has no second line.
- `e2e/library-grid.spec.ts`: the folder caption test (line 1093) was changed and failed on chromium and webkit before the fix; its caption selector and the new no-author assertion were then corrected (the latter also matched the author drawn on the cover). Added a guard test (line 1104) that a grid book keeps its author.

## Test results

| Suite | Result |
|---|---|
| `e2e/library-grid.spec.ts` and `e2e/accessibility.spec.ts`, chromium and webkit | 264 passed, 0 failed |
| `library-entry.test.ts` and `strings.test.ts` | 21 passed |
| `npm run check` | 0 errors, 0 warnings |

## Not verified

- Real cover images and `Continue reading` (the mock has neither).
- Grid groups below the first screenful.
- No device or installed build; no WebKit screenshots.

## Observations

- The bible header says mockups win over it; `AGENTS.md` and the mockups README say the bible wins. `AGENTS.md` was followed.
- `docs/references/eink-displays.md` says the chrome has no rounded corners; bible §8.2 keeps them.
