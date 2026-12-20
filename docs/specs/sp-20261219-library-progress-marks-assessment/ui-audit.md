# UI audit: progress and finished marks (TASK-17, 2026-12-20)

Method: browser preview build with a fake native bridge, Chromium, 390x844 at 2x (also 320 and 900 wide), Paper, Night and E-ink, compared by eye with the mockups. Screenshots are session-temporary, in `/tmp/claude-1000/s/293342560624/scratchpad/audit2/`.

References: bible §6.6, §6.7, §11; wiki index, `calm-technology.md`, `raskin-humane-interface.md`, `wcag-22.md`; mockups `library-grouped-*`, `series-folder-*`, `book-actions-*`, `confirm-clear-*` and their README.

## Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| H1 | High | The result of a book action (failed, busy, changed) was rendered after the last group, off screen on a long shelf, while focus returned to the cover: sighted readers saw nothing. | Fixed in `src/style.css`: sticky at the foot of the library on `page.card`; test in `e2e/book-actions.spec.ts`. |
| M1 | Medium | In a series folder the result line is on `page.sheet` without a card; bible §6.6 asks for `page.card`. | Open. |
| M2 | Medium | A result line stays until the next action, with no dismiss or timeout (§6.7), and shows in a folder opened later even when the book is not in it. Since H1 it also covers a band at the foot of the shelf; scrolling to the end clears the content. | Open. |
| M3 | Medium | Dialog title lacks "on all devices" (bible §6.6); it follows the mockup, the body says it. Spec OQ-04: owner to decide and align the bible. | Open, owner. |
| L1 | Low | Interim menu: `Cancel` is indented a few px from the rows. | Open. |
| L2 | Low | Folder title to subtitle gap is about 4 px tighter than the mockup. | Open. |
| L3 | Low | [ASSUMED] copy: "“Emma” changed. Nothing was changed." reads as a contradiction (suggest "was updated elsewhere"); the older "Refresh and try again" names no control. "In use" and "That didn’t work" read well. | Open, owner. |
| L4 | Low | Typographic cover breaks "Middlemarch" mid-word (not from this slice). | Open. |

## Matches

| Element | Paper | Night | E-ink |
|---|---|---|---|
| Progress bar (3 px, 6 px below cover, no number) | yes | yes | yes, 1 px line and 3 px black part |
| Finished disc (28 px, leading bottom corner, no bar) | yes | yes | yes, black edge |
| Folder card without marks; titles aligned | yes | yes | yes |
| Folder screen (back, title, subtitle, `Book N · year`, no footnote) | yes | yes | yes, black edge |
| Confirm dialog (card, Cancel focus first by test, stacks at 320) | yes | yes | yes, filled black `Clear` |

Expected differences, not findings: no actions sheet (interim menu per §6.6), no settings button, cloud marks or header sync line in these shots.

## Not audited

Cloud and download marks (not built), the Italian UI (not shown by the app), 200% text, `prefers-contrast`, screen readers, installed builds and e-ink hardware. WebKit ran the two specs, but no WebKit screenshot was compared.
