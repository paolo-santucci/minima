# minima UI design bible

> **Status:** Proposal, 2026-12-17. Built on `product-vision.md` and `product-narrative.md` (both approved 2026-12-17), spec §4 (`docs/Minima-Specification.md`) and the owner's answers of 2026-12-17.
> **Order of authority:** product vision, then the specification, then this file. Where this file and the spec disagree, the spec wins until it is updated. The spec changes this file needs are listed in §12.
> **Mockups:** the approved screens are in `docs/references/mockups/` (Paper, Night and E-ink). Where this file and a mockup disagree, the mockup wins and this file is corrected.
> **Sources:** each rule cites the vision (NS, P1–P5, B1–B3, NG1–NG3, D1–D3), a spec ID (UX-0xx) or a page of the reference wiki in `docs/references/`.

## 1. Principles

The design system serves the north star: *when you open a book, nothing competes with the text until you ask for something* (NS). Five rules follow from it.

1. **Two layers.** The *page* is the book: the publication, its typography and the marks the reader made. The *chrome* is everything else: controls, panels, notices, library, settings. The page has the screen to itself. The chrome is temporary and appears only when asked for (P1, UX-004, UX-005).
2. **One quiet line.** Apart from the text, the reading view shows one line, the status line (time or pages left in the chapter). It sits at the bottom edge, small and muted, and never moves the text ([calm technology](../references/calm-technology.md)).
3. **Defaults over options.** Every setting must earn its place (B1, NG3). The chrome has two levels at most: the controls, then one panel. Inside a panel, at most one "More" group ([progressive disclosure](../references/nielsen-progressive-disclosure.md)).
4. **Black and white must work.** Every screen is designed so it still works in pure black on white with no motion, which is the E-ink mode (§8). Colour and motion add comfort, never meaning.
5. **Never colour alone.** Every state that colour shows is also shown by shape, position, text or an underline ([WCAG 1.4.1](../references/wcag-22.md)).

Out of scope: the publication's own design (publisher CSS is respected except where the reader's typography overrides it, UX-015), and exported Markdown (governed by `docs/obsidian.md`).

## 2. Platform baseline

One minima look on Linux, Android and iOS, in a single WebView UI (owner decision 3). Each platform's *behaviours* are respected; its *look* is not imitated.

| Item | Rule |
|---|---|
| Chrome typeface | The system UI font (`system-ui`). Never overridden in the chrome. |
| Text scale | The chrome follows the OS text size. The page has its own size on top (§4.3). Chrome text, and the marks and icons drawn with it, are sized in `rem`; an icon grows at most to three quarters of its target. The 48 px target (`target.min`) and hairlines stay in CSS px. |
| System bars | Hidden while reading on Android and iOS; they come back with the controls and with whatever opens from them (owner decision 14, [mobile platforms](../references/mobile-platforms.md)). The page of the book takes their room, except a display cutout, and never moves or repaginates when they come back: the controls lie over it and keep clear of the bars. The iOS home indicator stays. Linux keeps its window decorations. |
| Safe areas | Interactive elements and the status line stay inside the safe-area insets and away from system gesture edges (UX-013). |
| Back | Android back and iOS edge-swipe close the topmost temporary layer: panel, then controls, then the book. Never more than one step. |
| Colour scheme | "Follow system" maps light to Paper and dark to Night (§4.1). E-ink mode is a setting, never chosen by the system (§8.1). |
| Contrast | `prefers-contrast: more` raises muted inks to full ink in every appearance (§4.1). |
| Motion | `prefers-reduced-motion: reduce` removes all motion (§7). |
| Hardware keys | Android volume keys can turn pages (§9.3). |

## 3. Brand

| Token | Value | Use |
|---|---|---|
| `brand.name` | minima | Always lowercase, also at the start of a sentence and in the window title. |
| `brand.tagline` | Nothing but the book. | Store listing, About, empty library. IT: *Nient'altro che il libro.* |
| `brand.washi` | `#F7F1E5` | Icon background (`src-tauri/icons/minima-washi.svg`). Paper's sheet is a paler, almost white version of it (`#FCFAF6`, owner direction 2026-12-17). |
| `brand.indigo` | `#244A65` | Icon monogram. Also the Paper accent. |
| `brand.ochre` | `#C68A36` | Icon detail. Source of the Paper highlight tint. Never used for text, because it is 2.6:1 on washi. |
| `brand.navy` | `#0B2143` | Dark icon background (`minima-dark.svg`). Store branding, dark scheme. |
| `brand.gold` | `#E1BC75` | Dark icon monogram. Also the Night accent. |
| `brand.cream` | `#F9EEDB` | Dark icon detail. Store branding only. |

Unlike Stesura, minima's reading appearances come from its icon: Paper is a pale washi, almost white, with indigo accents, and Night takes the dark icon's gold. This makes the app feel like its icon without adding any branded chrome. The wordmark is the word `minima` set in the page serif (§4.3), lowercase, with no logo lock-up.

**Voice** (from the product narrative): warm, calm, bookish, never salesy or jokey. Copy is in sentence case with no exclamation marks. Actions are named by their result ("Highlight", "Save to vault", "Remove downloaded copy"). The reading view never shows tips, prompts, ratings requests or "what's new" (NS, NG1, NG2).

## 4. Page tokens

Page tokens apply to the publication and to page-like text in the chrome, such as quotes in the Highlights panel. Each appearance defines the whole set. The appearance is a device-local preference (UX-016, DAT-004), never synchronized.

### 4.1 Appearances

| Token | Paper (default) | Night | E-ink |
|---|---|---|---|
| `page.sheet` | `#FCFAF6` | `#121821` | `#FFFFFF` |
| `page.ink` | `#23211D` (15.4:1) | `#DDD5C4` (12.2:1) | `#000000` (21:1) |
| `page.ink-muted` (status line, authors, captions) | `#5F5A50` (6.6:1) | `#A39B8B` (6.5:1) | `#000000` |
| `page.accent` (focus ring, active row, links in chrome) | `#244A65` (9.0:1) | `#E1BC75` (9.9:1) | `#000000` |
| `page.highlight` (tint behind highlighted text) | `#EEDDC4`, ink on it 12.1:1 | `#403C33`, ink on it 7.5:1 | none |
| `page.highlight-mark` (underline under highlighted text) | `#8A5A1B` (5.7:1), 1 px | `#E1BC75`, 1 px | `#000000`, 2 px |
| `page.rule` (decorative separators, selected-tab pill) | `#E4DDCF` | `#2A323D` | `#000000` |
| `page.card` (sheets, cards: a second paper tone) | `#F3EFE6`, ink on it 14.0:1, muted 6.0:1 | `#1B2330`, ink 10.8:1, muted 5.7:1 | `#FFFFFF` with a 1.5 px black edge |
| `page.selection` | system | system | inverted: `#FFFFFF` on `#000000` |

Ratios are against `page.sheet`, WCAG 2.x. Body ink is at least 7:1 in every appearance (AAA 1.4.6). Night uses an off-white ink on a blue-black sheet, not pure white on black, to reduce glare and halation.

- **Two themes** (owner decision, 2026-12-28). **Paper** is the default and matches the icon. **Night** is for dark rooms. **E-ink** is not a third theme but a mode of the screen, turned on in Settings (§8.1), and it draws both: Paper on e-ink is pure black on white, the column above, and Night on e-ink is its exact inverse, pure white on black.
- **Follow system** is on by default. It switches between Paper and Night with the OS scheme. Choosing a theme by hand turns it off. It works the same in E-ink mode, which it never changes.
- **More contrast:** with `prefers-contrast: more`, `page.ink-muted` becomes `page.ink`, and Paper's ink becomes `#000000`. This holds for the chrome and for the book's own text (the reader CSS takes the same ink).
- **Images** in the book are shown as published in every appearance. They are never inverted or filtered.

### 4.2 Marks on the page

| Mark | Paper and Night | E-ink |
|---|---|---|
| Highlight | `page.highlight` tint plus a `page.highlight-mark` underline | 2 px solid underline, no tint |
| Highlight with a note | Same as a highlight, plus a dotted underline in the same colour under the last word | Dotted 2 px underline under the last word |
| Active highlight (just jumped to from the panel) | Underline at 2 px until the next page turn | Underline at 3 px until the next page turn |
| Search or link target | Not styled by minima; the engine's default | Same |

There is **one** highlight style, not a palette (owner decision 15, [Hick's law](../references/hicks-law.md)). The tint alone is about 1.3:1 against the sheet, which is why every appearance also draws the underline (WCAG 1.4.1 and 1.4.11).

### 4.3 Typography

| Token | Default | Bounds and choices | Notes |
|---|---|---|---|
| `page.font` | Serif | **Serif** = Literata; **Sans** = Atkinson Hyperlegible; **Original** = the publisher's fonts | Bundled under OFL with their licences, never fetched from the network ([reading fonts](../references/reading-fonts.md)). Fallbacks: Georgia, serif / system-ui, sans-serif. |
| `page.size` | 100% | 80–180%, step 5% | Existing (spec §4.4). |
| `page.line-height` | 1.65 | 1.2–2.2, step 0.05 | Existing. Above Butterick's print range on purpose, for screens and WCAG 1.4.8 ([Butterick](../references/butterick-practical-typography.md)). |
| `page.align` | Justified | Justified or Ragged right | Owner decision 10. Justified always comes with `hyphens: auto` and the publication's `lang`. Ragged right is the WCAG 1.4.8 switch ([WCAG](../references/wcag-22.md)). |
| `page.paragraph` | As in the book | As in the book, none, or 0.25–2 times the text size, step 0.25 | Owner decision, 2026-12-28. The space above each paragraph; none is left below, so a heading keeps its own space. The publisher's indents always stay. A chosen value also replaces the wider breaks a book may set between scenes. `orphans: 2; widows: 2` are always added. |

Typography is injected as CSS through the engine. It never edits book files (UX-015). Values are normalized before CSS is generated.

### 4.4 Page geometry

| Token | Value | Notes |
|---|---|---|
| `page.margin` | 24 px (12–48, step 4) | Existing. The margin frames the text; the measure cap, not the margin, controls line length ([Dyson](../references/dyson-line-length.md)). |
| `page.measure` | about 66 characters, never above 75 | Set the paginator's maximum inline size in `em` (start at 34em for Literata and calibrate per font) so the average line is 60–70 characters at any size ([Bringhurst](../references/bringhurst-typographic-style.md)). |
| `page.columns` | 1, or 2 when two full measures fit side by side | For tablets in landscape and desktop windows. Uses the paginator's column count, not a separate layout. |
| `page.gap` | 2 × `page.margin` | The gutter between columns. |
| `page.layout` | Pages | Pages or Scroll (owner decision 11). Scroll is not offered in E-ink. Scroll shows one chapter at a time as one column at the measure, with `page.margin` above and below it; a choice of Scroll is kept while E-ink is on and applies again after it. |
| `page.status-height` | one line of the status text plus `space.2` above and the bottom safe inset | The publication never sits under the status line. |

### 4.5 The status line

The status line is the only permanent element besides the text (P1, UX-004). It shows one of two values, chosen by the reader:

| Mode | EN | IT |
|---|---|---|
| Time, under 60 min | `12 min left in chapter` | `12 min alla fine del capitolo` |
| Time, 60 min or more | `1 h 20 min left in chapter` (exact hours: `2 h left in chapter`) | `1 h 20 min alla fine del capitolo` |
| Time, last page | `End of chapter` | `Fine del capitolo` |
| Time, not available yet | `Chapter time unavailable` | `Tempo del capitolo non disponibile` |
| Pages | `8 pages left in chapter` / `1 page left in chapter` | `8 pagine alla fine del capitolo` / `1 pagina alla fine del capitolo` |
| Pages, last page | `Last page of chapter` | `Ultima pagina del capitolo` |

- **In the Scroll layout** there are no pages to count: the line shows the time, a tap on it changes nothing, and its accessible name leaves the action out.
- Time is the estimate from `docs/reading-core.md` and stays an estimate. Pages are screen pages at the current typography, so they change when the text reflows.
- **Switching:** a tap on the status line cycles Time → Pages → Time, and the choice persists on the device (owner decision, 2026-12-17). The same choice is in the appearance panel (§6.5) so it can be found. This changes the spec's "Reveal/hide controls" row; see §12.
- **Optional extras**, both off by default (owner decision 12): a clock at the left end and battery level at the right end, so the chapter value stays centred. They are for full-screen e-ink reading, where the system bar is hidden. Turning one on is the reader's explicit choice, which is how this stays consistent with P1. The clock follows the device's 12/24-hour setting.
- **Style:** chrome font, 0.75rem, `page.ink-muted`, tabular numbers, centred, one line, truncated with an ellipsis rather than wrapped.

## 5. Chrome tokens

The chrome takes its colours from the active appearance, so there is no separate chrome palette. That keeps E-ink automatic.

| Token | Value |
|---|---|
| `chrome.surface` | `page.sheet` |
| `chrome.text` | `page.ink` |
| `chrome.text-muted` | `page.ink-muted` (never opacity; opacity makes greys on e-ink) |
| `chrome.border` | Buttons have **no border** (§5.1). 1 px `page.rule` for separators; 1 px `page.ink-muted` (≥ 3:1, WCAG 1.4.11) only around form fields and on the edge of a sheet |
| `chrome.overlay-edge` | 1 px `page.ink-muted` on the edge that meets the page. No shadows in any appearance. |
| `chrome.focus` | 2 px solid `page.accent`, offset 3 px (inset −2 px on borderless rows; −1 px on text fields and combo boxes, where it covers the field's own edge so only one line shows) |
| `chrome.pressed` | Paper and Night: `page.rule` fill. E-ink: inverted (ink fill, sheet text). |
| `chrome.disabled` | `chrome.text-muted` plus a reason in words where it helps; never opacity |
| `chrome.danger` | Paper `#9E2F22` (7.0:1); Night `#F0A08F` (8.6:1); E-ink `#000000`. Always paired with a text label. |
| `type.chrome` | `system-ui`, 1rem; small 0.875rem; status 0.75rem; panel heading 1rem, weight 600 |
| `type.wordmark` | page serif, 36 px (2.25rem), lowercase |
| `space.*` | 4 px scale: `space.1` 4, `space.2` 8, `space.3` 12, `space.4` 16, `space.6` 24, `space.8` 32, `space.12` 48 |
| `target.min` | 48 × 48 CSS px for every control (UX-014; the existing `--minima-touch-target`) |
| `radius.control` | 14 px for rows and list items; 16 px pills; icon buttons are circles. The same in E-ink. |
| `radius.overlay` | 24 px on the top corners of a sheet; 16–20 px for cards; 8 px for covers. The same in E-ink. |
| `icon` | **Fine line + typographic** (owner choice, 2026-12-17). Objects are drawn as 24 px line icons, 1.5 px stroke (E-ink 1.9 px), `currentColor`, round caps and joins: a bookshelf for Library, a cloud for sync (its mark shows the state as a shape, never as colour: a check for synced, two opposed arrows for syncing, a bold exclamation mark for attention, so the three still differ at 24 px in E-ink), a half-open book with + for Import, the same half-open book with → for Export, a gear for Settings, three rising bars beside a down arrow for the library View (group and sort; owner choice V1, 2026-12-18), and × for close. Reading actions are marks from the page, set in the page serif: § for Contents, “ ” for Highlights, "A*a*" for Appearance and … (ellipsis) for more. The selection bar follows the same rule (owner choice, 2026-12-18): `Highlight` is a page-serif *a* on a `page.highlight` tint with a solid underline (H2; E-ink: the letter and the underline, without the tint), `Add note` is a line quill over a dotted underline (Q1), echoing the dotted mark of a highlight with a note, and `Export quote` is a page-serif “ followed by the Export arrow (E1). The stroke weight matches the serif strokes so the two halves read as one set. Always with a visible label, except the universal ones: back, close, more (…), add and settings (gear), which carry an accessible name |
| `panel.width` | `min(100%, 24rem)` |

The `danger` ratios were computed against the respective sheets on 2026-12-17.

### 5.1 Buttons

The chrome uses quiet, rounded buttons: no borders, no boxes, no shadows. Soft shapes (pills, rounded rows and cards, rounded sheets) carry selection and grouping instead of lines (owner direction, 2026-12-17). The touch target is 48 px whatever the drawing.

| Kind | Look | Use |
|---|---|---|
| **Tab item** | Icon above a 12 px label, full-height cell, equal widths | The reader's bottom bar (§6.2). The open sheet's item gets a 56 × 32 px pill (`page.rule`) behind its icon and an `page.accent` semibold label; in E-ink the pill is black with a white icon. |
| **Icon button** | A 24 px icon in a 48 px circular target, no label | Only library (back), close, more and import. It has an accessible name. |
| **Row** | Full-width text row, 48 px minimum | Lists: contents, highlights, settings, menus. |
| **Text button** | `page.accent` text, no border | Secondary actions in notices and dialogs ("Undo", "Not now"). |
| **Filled button** | `page.ink` fill, `page.sheet` text, `radius.control` | The one primary action of a dialog or form. At most one per screen. |

Bordered "pill" buttons are not part of the system.

## 6. Components

### 6.1 Reading view (UX-004)

- Shows the publication and the status line, nothing else (P1). There's no toolbar, title, progress bar or page number on the page.
- **Running head, optional** (owner direction, 2026-12-17): `Show chapter title` puts the current chapter's title at the top of every page, 12 px page serif, uppercase with 0.12 em tracking, `page.ink-muted` (E-ink: black). It's off by default. It owns one line: with it on, the publication starts one line (1.75 rem) below the top inset, whether or not the controls are open, so the text never sits under the head and does not move when the controls come and go. Headings that the book itself prints at the start of a chapter are part of the text and are never hidden.
- The publication area does not resize when the controls come and go. The controls overlay it (current grid in `src/style.css`, kept).
- Errors that put the reader's data at risk may appear over the page (D1), as a notice (§6.7). Nothing else may.

### 6.2 Controls (UX-005)

Controls appear on a centre tap, with Escape or Enter on Linux, or from the screen reader. They disappear on a tap on the page, Escape or Back. There is no "Hide" button: the page itself is the way back.

The design applies four wiki rules. [Hick](../references/hicks-law.md): three choices instead of nine. [Fitts](../references/fitts-law.md): equal, full-width targets in thumb reach. [Progressive disclosure](../references/nielsen-progressive-disclosure.md): page turning already lives in the tap zones and keys, so it needs no buttons. [Calm technology](../references/calm-technology.md): sync state is a quiet line of text beside the control that acts on it.

- **Top bar:** the library icon (back to the library), then two centred lines: the book title in the page serif, and under it the chapter and sync state in `page.ink-muted`, for example `Chapter 1 · Synced`. This line is P5's sync status. Its states are `Synced`, `Not synced yet`, `Syncing…` and `Sync off`, and tapping it opens the sync details. At the trailing edge, opposite the library icon, is the sync cloud (owner decision, 2026-12-24), the same control as in the library (§6.6): a tap synchronizes at once and opens nothing over the page, its mark shows the state, and the title line says it in words (also in a polite status region for screen readers). It stays off the bottom bar, whose three items act on the page.
- **Position row**, above the bottom bar: a 6 px rounded track (`page.rule`, the part read in `page.ink`) with the reader's position in the book, and under it, in 12 px muted chrome text, `Chapter 1 of 61` on the left and the status line's value (`12 min left in chapter`, or the pages left) on the right. While the controls are shown, the status line moves into this row, so nothing sits under the bar. It is read-only and gives the spatial cue a printed book gives ([paper vs screen](../references/paper-vs-screen.md)). A 1 px `page.rule` separates the row from the bottom bar, as in the mockup. Whether the reading position is saved (`Saved`, `Saving…`, `Not saved yet`) is said to screen readers only and never drawn; a failed save is a banner (§6.7).
- **Bottom bar**, three tab items: § `Contents`, “ ” `Highlights`, A*a* `Appearance`. Contents and Highlights open the book map (§6.3); Appearance opens its sheet. **Export is not on the bar** (owner decision, 2026-12-18): it acts on the whole book, not on the page, and is used about once per book, so it lives in the book map header (§6.3) and in the library book actions (§6.6).
- **No Previous and Next buttons.** Pages turn with the tap zones, swipes and keys (§9). Screen readers get "Next page" and "Previous page" as accessibility actions on the publication, so no one loses a way to turn pages.
- In Italian the three labels are `Indice`, `Evidenziazioni` and `Aspetto`. All three fit a 390 px phone at 12 px.

### 6.3 Book map: Contents and Highlights (UX-006, UX-007)

Contents and highlights are one screen, the **book map** (owner choice, 2026-12-17). It opens **full screen**: keeping a strip of the page under it adds nothing, and the whole height goes to the book.

- **Two doors.** § Contents opens the map on `Everything`, scrolled to the current chapter. “ ” Highlights opens it filtered to `Highlights`. The reader bar is not shown on the map; the filters do the switching.
- **Header:** a close icon (back to the page, same position as the page's library icon), the book title in the page serif at 24 px, the author, and one muted line: `Chapter 2 of 61 · 4% read · 3 highlights`.
- **Export** (owner decision, 2026-12-18): the header's trailing corner holds one `Export` icon button (the half-open book with →), opposite the close icon. The map shows the chapters, highlights and notes, so the reader exports what they see. It opens the export sheet (§6.3.1) over the map: `Save to vault` (marked with the Obsidian book icon) first where it exists (PR #17), then `Export map` (the book map as an Obsidian canvas, OBS-012), then the other actions this platform supports. With a vault chosen in Settings, both write directly with no dialog.
- **Header.** Close and Export on the first line; under them the title in the page serif (semibold), the author and one line of facts (`Chapter 1 of 61 · 3% read · 2 highlights`).
- **Filters:** three pills, `Everything`, `Chapters`, `Highlights` (IT: `Tutto`, `Capitoli`, `Evidenziazioni`). The selected one is filled `page.ink` with `page.sheet` text (E-ink: black, white text); the others are muted text, with no border (§5.1). The pill is drawn 28 px high inside a 48 px target. `You are here` takes the short form of the status value, `You are here · 12 min left`, and only `You are here` where the value is unknown.
- **Rail:** a 1.5 px vertical line down the leading edge, `page.ink` for the part already read and `page.rule` after it (E-ink: black throughout). Each chapter is a node: a filled dot when read, an 18 px `page.accent` ring where the reader is now with `You are here · 12 min left` under the title, a hollow dot when unread. The chapter title is in the page serif, with its first line in italics under it.
- **Highlights on the rail:** each sits under its chapter, marked on the rail with a “ in `page.highlight-mark`. It's a `page.card` with 14 px corners (E-ink: white with a 1.5 px black edge), the passage in italic page serif, the note under it in the chrome font. Tapping it jumps to the passage; long-press, right-click, the keyboard menu key or the focus-only `Highlight actions` button opens a small sheet (§6.3.1; from 600 px a card like the note's, §6.4, under the highlight) with `Edit note` (or `Add note`) and `Delete`, with an undo toast rather than a confirmation ([Raskin](../references/raskin-humane-interface.md)). The card itself never shows a field or a button. `Edit note` opens the note sheet (§6.4); closing either sheet returns the focus to the card.
- With `Highlights`, chapters without highlights are left out, and the chapter rows lose their first lines.
- **Scrolling and pages:** Paper and Night scroll. E-ink pages the map (§8.2).
- The current chapter has `aria-current`; the rail is decoration and hidden from screen readers, which read a plain list of chapters and highlights.
- **Focus.** Opening the map moves the focus to the map (its opener leaves the screen with the bar). While it is open the page, its focus-only buttons and the status line are `inert`, so Tab and screen readers stay on the map. Closing it returns the focus to the item that opened it. The export sheet opened from the header is modal: it puts the focus on its close icon, makes everything beneath it inert and returns the focus to the header's `Export` button when it closes.

### 6.3.1 Sheets: Appearance and Export

- One sheet at a time. On a phone it rises from the bottom bar and leaves the top bar and a strip of the page visible above it, because changing type or theme needs the page in view. Its surface is `page.card` with 24 px top corners, a small grab handle and a 1 px `page.rule` edge, no shadow or scrim (E-ink: white with a 1.5 px black edge). On screens 600 px or wider it's a side sheet at the trailing edge, `panel.width`; in portrait the Appearance panel stays at the bottom (§6.5) (the library's `View`, the note and `Export` are small cards instead: §6.6, §6.4 and below). The header holds the title and a close icon.
- The bottom bar stays visible under the Appearance sheet, with its item marked. The Export sheet opens from the book map header or the library book actions, over that screen; closing it returns the focus to the map's `Export` button or to the book.
- **Export card** (owner decision, 2026-12-26). On screens 600 px or wider the Export sheet is a card like the library's `View` (§6.6), `panel.width` wide and only as tall as its rows. From the map it hangs 8 px under the `Export` button with the right edges aligned; from the library it hangs under the book with the left edges aligned. On every size a press outside closes it.
- **Export rows (built 2026-12-25).** Rows of at least 56 px with a 24 px icon, a label and one muted 14 px line saying where the note goes. `Save to vault` (the notes folder, or the vault's name), `Export map` (`Canvas · ` and the canvas folder) and `Export Markdown…` (`Choose where to save the note`), which opens the dialog, then, with a vault, the line `Vault: Reading. Folders and templates are in Settings.` On iPhone, iPad and Android `Share note…` (`As text and a Markdown file`) takes the place of the dialog. The rows are the same with and without a vault (2026-12-26): each export depends on its own settings only. `Save to vault` needs a vault that can be reached, and `Export map` a canvas folder too. A row that is not set up says `Set it up in Settings` and opens Settings at its section, `Obsidian` for the vault or `Book map` for the canvas folder, with the focus on the section's name; closing Settings returns to the export sheet, over the library or the open book. In the browser preview: `Export Markdown` and `Update Markdown copy`. The mockups' `Save note to vault`, `Save book map` and full file name are not used: the labels are `Save to vault` and `Export map` (§6.3), and an existing note may have another name.

### 6.4 Selection bar

- **One bar, two uses (FR-28).** It appears next to a text selection, or after a tap on an existing highlight. It sits below the selection on touch (the OS selection menu is above it) and above it on desktop, flips to the other side when there's no room, and never covers the selection. When neither side has room (the selection fills the page), it takes the side with more room and is clamped inside the page area; this is the only case where it may lie over the selection. It also yields to the Undo toast: while a toast shows at the top, its bottom edge is the top of the bar's usable area (a keep-out band), so the bar flips below the selection instead of lying under the toast, and moves once if the toast appears or ends while it is open. Its surface is `page.card` with a 1 px `page.rule` edge, fully rounded ends (a pill) and no shadow (E-ink: `page.sheet` with a 2 px black edge); focus is `chrome.focus` and pressed is `chrome.pressed` (E-ink: inverted instantly).
- **Icon actions, 48 px each, 8 px apart,** each with an accessible name and, on desktop, a tooltip. A selection offers `Highlight` (serif *a* with underline) and `Add note` (quill over a dotted underline), see the icon token. An existing highlight offers `Edit note` or `Add note` and `Remove` (trash). E-ink: 2 px solid strokes, no grey fills, instant inversion when pressed.
- `Highlight` draws the mark, clears the selection, closes the bar and returns focus to the text. There is no toast: the mark is the feedback. `Add note` creates the highlight first, then opens the **note sheet**.
- **Note sheet.** A compact sheet in the §6.3.1 pattern, titled `Note`: a labelled textarea (limit 200000 characters) and `Done`, with the top bar and a strip of the page visible. Below 600 px it is a bottom sheet with the §6.3.1 surface and edge (`page.card`, 24 px top corners; E-ink white with the 1.5 px black edge). At 600 px and wider it is a card like the library's `View` (§6.6), `panel.width` wide, 8 px under the last line of the passage the page shows and aligned with the passage's left edge (owner decision, 2026-12-26). With no room under the passage it goes over it, and it covers the passage only when neither side has room. It follows the passage when the page is laid out again. Opened from the book map, it hangs under the highlight's card. The note is saved on every change. `Done`, Escape, Back and a tap on the page all save and close; none discards. An empty note leaves a plain highlight.
- **Remove** closes the bar and shows the §6.7 toast `Highlight removed` with `Undo`. The removal is committed only when the toast ends, so `Undo` restores the highlight, its note and its ID without a sync operation. Closing the book or quitting commits it.
- **Overlap merges.** A selection that overlaps or touches an existing highlight (no character between them), or lies inside it, merges with it into one highlight instead of making a duplicate; highlights in different sections never merge. Notes are kept: joined in document order with a blank line. The earliest-created highlight keeps its ID (owner decision, confirmed). A merge shows the §6.7 toast `Highlights merged` with `Undo`, lasting 6 s like `Highlight removed`, and is committed on the same terms as a removal; `Undo` restores every merged highlight, its note and its ID without a sync operation. A selection that lies inside a highlight changes nothing and shows no toast.
- **Merge refusals.** A merge is refused, and every highlight stays as it was, when the joined note or the merged text would exceed 200000 characters, when the merged range's CFI would exceed 8192 characters (the journal's limits), or when a merged highlight has an unresolved annotation conflict. The refusal is a 6 s §6.7 toast with no action and no pending change: `Not merged: the combined note is too long.`, `Not merged: the combined passage is too long.` or `Not merged: a highlight has versions to review.`
- **Export quote** (owner decision, 2026-12-18; OBS-014). Both variants also offer `Export quote` (serif “ with the Export arrow). On a selection it saves the highlight first, then exports it. On Linux the quote is written to the quotes folder and the toast says `Quote saved`; on iOS and Android the share sheet opens, and nothing is shown afterwards because the OS does not report the outcome. *Built (2026-12-25).* The action sits after the note action and before `Remove`. A merge it causes is saved at once and shows no `Undo`, because the quote names the merged highlight. A cancelled save dialog says nothing; a failure is a notice that stays until dismissed.
- **Keys** (a selection or highlight is active; fixed, not configurable): `H` highlights, `N` highlights and opens the note sheet, `E` exports the quote, Escape cancels. Right-click on a highlight opens the same bar.
- **The page holds still while text is selected** (UX-011): in the Pages layout neither the finger nor the browser moves it, a swipe does nothing until the selection is dropped, and a cancelled selection never moves the position.
- **Selecting on to the next page** (owner request, 2026-12-28). In the Pages layout, an end of the selection held for 800 ms at the last word of the page goes on to the next page, and one held at the first word goes back to the page before; the selection goes on there. One page at a time: the finger leaves the edge of the text before it can ask for another. Letting go, or moving on, turns nothing. The new page opens with its first word selected (going back, its last one), which shows that the selection goes on; until the finger comes away from the line of the turn, nothing more is taken. While it is dragged, a selection takes only text on the page shown, and it stays in its chapter.
- **In E-ink mode the bar hides while an end is dragged** and comes back when the end is let go, or after it has rested for 1 s where the system does not tell of the release (§8.3).
- **Known gap.** Making a selection needs a pointer or touch. There is no keyboard or screen-reader way to start a highlight (owner decision, 2026-12-18); NFR-06 doesn't claim it.

### 6.5 Appearance panel (UX-008, UX-016)

The panel is a low card at the foot of the page, so that the text above it shows each change at once (owner decision, 2026-12-28). It is a small menu: the first page has the theme, and a row for each page of the other choices. A page holds three rows of controls or so; a new choice that would make one higher goes to another page.

First page, with the four rows always two by two (owner decision, 2026-12-28), and 10 after them:

1. **Appearance:** Paper · Night, plus a `Follow system` switch, beside them where it fits. E-ink mode is in Settings (§6.8).

`Text`:

2. **Font:** Serif · Sans · Original.
3. **Text size**, in percent.
4. **Alignment:** Justified · Ragged right.

`Spacing`:

5. **Line spacing**, **Paragraph spacing** and **Margins.**

`Page`:

6. **Layout:** Pages · Scroll. In E-ink, Scroll is unavailable and shows the reason ("Not available in E-ink").
7. **Page extras**, all off by default: `Show chapter title` (a running head), `Show clock`, `Show battery`. And the **status line** mode: Time · Pages.

`Page turning`:

8. **Tap zones:** Edges · Forward anywhere (§9.1).
9. **Volume keys turn pages** (Android only). On in E-ink and off in Paper and Night until the reader chooses; a choice holds in every appearance.

First page, last:

10. `Reset appearance`. It resets everything in this panel to the defaults. E-ink mode stays, because it describes the screen.

A group whose choices name themselves (theme, font, alignment, layout, extras) has its name for assistive technology only. A page has Back beside its title and Close at the end. Back, Escape and the Android Back return to the first page, with the focus on the row, before they close the panel. From 360 × 720 px with the system bars no page scrolls, and a third of the text area or more stays in view; larger text or a smaller window can do worse. From 600 px in landscape the panel stands at the side instead.

**A range** (owner decision, 2026-12-28) looks the same for every value here, text size included, with E-ink mode on and off: the name with the value in brackets, and under it a slider between a − and a + button of 48 px. The buttons move one step and spare a drag, which is slow on e-ink. At a limit the button is `chrome.disabled`; in E-ink it is hidden with its space kept.

Changes apply immediately, with no Apply button, and keep the reading position (AC-04). Nothing in this panel is synchronized.

### 6.6 Library (UX-001, UX-002)

The library shows **covers** (owner decision, 2026-12-17).

- **Header:** the `minima` wordmark, then three icon buttons: sync, add (Import EPUB) and settings (`Settings`, gear; owner decision 2026-12-18, UX-017). The **sync cloud** is named `Synchronize now`, and a tap does that and opens nothing (owner decision, 2026-12-24, which replaces the panel behind the icon). Its icon shows the state as a shape inside the cloud, never as colour alone: nothing while sync is off or before the first run, a check once synced, two opposed arrows while a run is under way and an exclamation mark when the reader is needed; the line under the header says the same in words and describes the button. A second tap during a run starts nothing. While no run can start (sync off, authorization needed, another change under way) the icon is drawn in `page.ink-muted` and is `aria-disabled` but still operable: a tap then opens the sync details, which give the reason, so a tap is never without an answer.
- **Sync line:** under the header, one muted 12 px line: `Synced with Dropbox 2 min ago`, or `Sync off` when no provider is active. It is the way to the sync details, as the title line is in the reader (§6.2), so words always lead to words and the cloud always acts ([Raskin](../references/raskin-humane-interface.md) on monotony, [progressive disclosure](../references/nielsen-progressive-disclosure.md) on a findable second level, [calm technology](../references/calm-technology.md) on state at the periphery). It is a 48 px target with a 16 px chevron, down while the details are closed and up while they are open. It is a polite live region, so state changes are announced, and it stays empty until the settings have been read.
- **Sync details** (the panel behind the sync line; owner decisions, 2026-12-23 to 2026-12-27; [mockups](../references/mockups/sync-details-paper.png)). A non-modal pop-up that floats over the library just under the sync line, so opening it never moves the shelf: width `panel.width`, on `page.card` with a 1 px `page.ink-muted` edge (E-ink: black) and 16 px corners, no shadow, as the §6.7 card, with `space.4` padding and `space.3` between blocks. Top to bottom, and nothing else:
  - **State:** the cloud with its mark, one sentence that says how it is (`Everything is synchronized`, `Changes to send`, `Synchronizing`, `Dropbox can’t be reached`, `Sign in again`, `Two choices for you`, `Synchronization is off`…) and at most one line that says what it means. Words such as journal, capture or revision never appear here.
  - **One action**, a filled button, only when the reader can put things right from here: `Connect a cloud`, `Sign in again`, `Review and connect` or `Choose what to keep`. Each opens the page of Settings that does it.
  - **Choices:** one Row per book or highlight with competing versions, with what it is about; each opens its review dialog (§6.7). While choices wait the sync line says so too (`Two choices waiting`). Nothing is listed while a change of this device waits to be captured, because no choice can be taken then.
  - **Facts:** label and value lines for the last time, the service, the books not on this device and the changes to send.
  - **Last row:** `Manage synchronization` with a forward chevron, which opens the Synchronization page (§6.8); while a run is under way `Cancel synchronization` takes its place.

  It starts no run and has no `Synchronize now`: the cloud stays in view above and is the one way to start one. In the reader it is the same panel with the state and the facts only, and it says that choices are found in the library. The sync line carries `aria-expanded`, which describes this panel. It scrolls inside itself when it is taller than the window. Escape or Back closes an open review first, then the panel, and focus returns to the sync line. A press outside it closes it too and does nothing else, so it never opens a book by accident; the header and the sync line stay live. Tabbing on to the shelf closes it, so the focus never hides under it. Opening Settings closes the panel first, so the two never show together. In the browser preview the panel says that synchronization is not available and leads nowhere. The rules behind it: state at the periphery and only what is needed at the centre ([calm technology](../references/calm-technology.md)), the rest one level down ([progressive disclosure](../references/nielsen-progressive-disclosure.md)), one action instead of several ([Hick](../references/hicks-law.md)).
- **Continue reading:** a rounded `page.card` card (20 px) with the book last opened, with its cover at 84 × 126 px, then `Continue reading` in italic page serif (14 px, `page.ink-muted`), the title in the page serif (20 px, semibold), the author, and where the reader is: `Chapter 3 · 12 min left in chapter`. The time is the estimate the status line showed when the book was left (kept on the device); with no estimate, only the chapter is shown. Tapping it resumes. There's no percentage, streak or stat (NG1).
- **Library grid:** under the heading `Library · 6 books` (italic page serif, 15 px, `page.ink-muted`), covers in a 2:3 frame, three columns on a phone and more on wider screens, gap `space.4` (16 px) across and 20 px down. Under each cover there's the title (page serif, 13 px, two lines at most) and the author (one line, ellipsis). Grouped by author, the heading already names the author: the cards leave that line out and the title may take three lines (owner decision, 2026-12-28). A folder card keeps its count, and so two lines for the series name. Tapping a cover opens the book.
- **Grouping and sorting** (owner decision, 2026-12-18; LIB-010, UX-018). The heading row ends with a `View` button (bars-and-arrow icon) that opens a sheet in the §6.3.1 pattern with `Group by` (Author · Publication year · Title), `Sort by` (Publication date · Author · Title) and an Ascending · Descending switch; changes apply at once and stay on the device. On screens 600 px or wider the sheet is instead a small card that floats over the library under the `View` button (owner decision, 2026-12-25): 18 rem wide with its right edge on the button's, only as tall as its options, on `page.card` with a 1 px `page.ink-muted` edge (E-ink: black), 16 px corners, no shadow and no grab handle, like the sync details. It scrolls inside itself in a short window; with too little room under the button it goes over it, and it covers the button only when it does not fit there either. On every size a press outside closes it. The Ascending · Descending pair shows no visible group label: its group is named `Order` by a visually hidden legend. `View` is disabled while a resume review or a removal confirmation is pending, so the sheet never hides an open decision. Defaults: grouped by author, sorted by publication date, ascending. Group headings use the grid heading style (italic page serif, 15 px, `page.ink-muted`) and sit above their covers; title groups are `A–C` … `V–Z` and `#`, and unknown authors or years come last.
- **Series folders** (LIB-011, UX-019). Two or more books of one series fold into a card: the first book's cover over two 1 px offset frames in `page.rule`, the series title in the cover-title style and `N books` in the author style. It sits in the group of its lowest-positioned book. A folder card has no book actions: long press and right-click do nothing. Tapping the folder card opens a full-screen list in the grid style, on the page appearance, in series order whatever the View choices.
  - **Folder screen** (as drawn in the [series folder mockups](../references/mockups/series-folder-paper.png); owner decision, 2026-12-19). At the top, a back-chevron line icon button (§5) named `Back`, then the series title in the page serif (24 px, semibold) and, under it, one muted 14 px line: `<author of the first book> · N books in your library`. Under each cover, the title and then, in the author style and in place of the author line, `Book N · year`. Any unknown part is left out with its separator, and a book with neither has no caption. No footnote: the mockups' closing sentence is not part of the screen.
  - **Folder behaviour.** Back or Escape closes the folder and returns focus to its folder card, with the library at the same scroll position. Escape closes the topmost layer first (confirmation, book actions sheet or review), then the folder (§9.3). A folder left with fewer than two books closes, and the remaining book shows as an ordinary card with focus. Opening a book from a folder closes the folder; on return from the reader, focus goes to its folder card. A confirmation, review or status raised from a book in the folder is shown at the foot of the folder, over the list, on `page.card`.
- **Not on this device** (LIB-012). A book whose bytes are not local carries a 28 px `page.card` disc with a 1 px `page.ink-muted` edge (3:1 against the disc) at the cover's bottom trailing corner, holding a 16 px cloud line icon in `page.ink-muted`. It is one shelf: books on this device, books known from other devices follow the same grouping, sorting and series folders, and count in `Library · N books`. A folder card carries no disc. The whole cover is the target, never the disc alone. The disc is not a control: hover, focus (`chrome.focus`) and press belong to the cover. No card is ever disabled.

  | State | Paper and Night | E-ink | Accessible name adds | Tap |
  |---|---|---|---|---|
  | Not on this device | Cloud disc | White disc, 1 px black edge, black cloud | `not on this device` | Downloads, then opens |
  | Downloading | The disc plus a 2 px `page.accent` ring around it, filled clockwise from the top by the bytes received | The disc becomes a pill: 28 px high, at least 28 px wide, 6 px inline padding, the same corner, holding the percentage instead of the icon in 12 px chrome text, weight 600, tabular numbers (`40%`, up to `100%`) | `downloading, 40%` | Cancels, with no confirmation |
  | Downloading, total unknown | The disc and cloud with the ring's track only: 2 px `page.rule`, no filled part | The pill holds `…` | `downloading` | Cancels |
  | Download failed | `!` in `chrome.danger` instead of the cloud, 16 px, weight 600 | Black `!` | `download failed` | Retries |

  The ring and the percentage change value only: no spin, sweep or transition, in every appearance, so reduced motion and E-ink need no separate rule (§7). A book on this device has no disc. Toasts (§6.7), one at a time:

  | Cause | Sentence |
  |---|---|
  | Download cancelled by tapping again | `Download cancelled` |
  | Tap offline or with sync off | `This book isn’t on this device yet. Connect to download it.` |
  | Tap on another book while one downloads | `Another book is downloading. Try again when it finishes.` |
  | No copy of the book in the sync folder to download | `This book can’t be downloaded yet. Synchronize on a device that has it.` |
  | Tap on a protected or damaged book (a journal book minima cannot open) | `This book can’t be opened. It’s protected or damaged.` |
  | Tap while storage is busy (for example during synchronization) | `Storage is busy. Start a fresh action.`, the existing contention sentence |
  | The installation is put off | The existing sentence for that reason |
- **Covers** come from the EPUB's declared cover image. When a book is imported, or first opened on a device that has no thumbnail of it, a small thumbnail is made and kept in a device-local table beside the catalog, never loaded from the book BLOB for the list (LIB-003, LIB-004). A book without a cover gets a **typographic cover** drawn from page tokens, left-aligned and vertically centred: `page.sheet` ground, 1 px `page.ink-muted` frame, the title in the page serif (13 px, semibold), a 24 × 2 px `page.accent` rule and the author in the page serif (9 px, `page.ink-muted`). Its text follows the OS text size only as far as the frame holds five title lines and the author, so a cover never clips a line. It follows the appearance, so it is black on white in E-ink. Real covers are shown as published in Paper and Night. In E-ink the panel renders them in grey, which the mockups simulate. A copy travels with the library as the book's cover object (LIB-016), so a cloud card shows the cover downloaded with the library; until it arrives, or when there is none, the card keeps the typographic cover. A downloaded cover never replaces one the device made.
- **Reading progress** (owner decision, 2026-12-18; LIB-014, LIB-015). A book in progress shows a bar directly under its cover, 6 px below it and as wide as the cover: a 3 px rounded track in `page.rule` with the part read in `page.ink` (E-ink: a 1 px black line for the track and a 3 px black bar for the part read; no greys). A book not started shows nothing. A finished book shows no bar and a check mark in the same 28 px disc as the availability signifier, in the cover's **leading** bottom corner; the cloud keeps the trailing corner. No percentage or count is drawn ([calm technology](../references/calm-technology.md), NG1): the bar is peripheral, and the number is only in the accessible name (`42% read`, `finished`). Books without a bar keep the same 9 px gap, so titles stay aligned across a row. Series folders show no progress.
- **Book actions sheet** (owner decision, 2026-12-18; LIB-013). Long-press (touch), right-click or the keyboard menu key (Linux) on a cover opens one modal sheet in the §6.3.1 pattern, as does the focus-only `Book actions` button on the cover; the trigger carries `aria-haspopup="dialog"`, its expanded state and the book title. A tap still only opens the book, and no buttons sit on the grid. The sheet is anchored to nothing: it has no outside-tap dismissal, one sheet is open at a time, and its close icon takes the focus when it opens. Its header holds the book's title and, under it, the author, the state of the copy (`On this device`, `Not on this device`) and, when there are any, the counts (`42 highlights, 7 notes`).
  - **Rows** follow the LIB-013 order, each at least 56 px high with a 24 px line icon and its label: `Export…` for a book on this device, which closes the sheet and opens the export sheet (§6.3.1) over the library, `Edit details…` for a book on this device (LIB-021), which opens the form below in the same way, `Mark as finished` or, on a finished book, `Mark as unfinished` (no confirmation: each undoes the other; LIB-015), `Merge with the other copy` (`Merge with the other N copies`) on a book that is on this device and has another copy on the shelf (LIB-020), with the hint `Highlights and notes come together in this one.` under it, `Remove downloaded copy` when a local copy exists and a remote copy is known, with the hint `Highlights and notes stay. It downloads again when opened.` under it, then, after a `page.rule` divider and in `chrome.danger`, `Clear highlights and notes` and `Remove from library`. A row that does not apply is left out, not disabled, and no row is ever dimmed.
  - **Confirmations.** `Clear highlights and notes` and `Remove from library` ask first, in the §6.7 Dialog, which names the consequence and the count: `Clear 42 highlights and 7 notes?` and `Remove “Emma” from the library on all devices?`, because they reach every device and cannot be undone from a toast ([Raskin](../references/raskin-humane-interface.md)). The confirming button repeats the verb (`Clear`, `Remove`) in `chrome.danger`; `Cancel` has the focus first. `Remove downloaded copy` asks no confirmation anywhere in the library, in the sheet or in the synchronized books list: it evicts at once and keeps the highlights, the notes and the reading position, and the card goes back to `Not on this device`.
  - **Editing the details** (LIB-021, 2026-12-28). The form is a sheet named `Edit details`, with the book's title under it and the fields of §6.8 in one column: `Title`, `Authors`, `Year`, `Series`, `Number`, then one filled `Save` button. The authors' hint teaches the notation (`Separate the names with &. Write && for an ampersand inside a name.`). `Number` is disabled without a series, and its hint says so. A refused value is said under its field, which takes the focus; a save that fails is said above `Save` and keeps the text. Close, Escape and Back discard without a question, and the focus returns to the book. The row's icon is a pencil; the quill stays the note's.
  - **Merging copies** (LIB-020, 2026-12-26). The copy whose sheet is open is the one kept, so there is nothing to choose in a second step ([Hick](../references/hicks-law.md)). It asks first, because a merge acts on every device and no single action undoes it ([Raskin](../references/raskin-humane-interface.md) keeps confirmations for such steps), in the §6.7 Dialog with a primary, not a danger, confirming button: the highlights are kept and the other copy can be restored. The outcome is said in the library's status line; a merge that cannot keep every highlight says how many and changes nothing. Its icon is two strokes that join into one arrow.
  - **OQ-05 closed (owner, 2026-12-25).** The counts and the hint follow the approved mockups.
  - Screen readers get the same actions as accessibility actions on the cover. Removed books can be restored from Settings → Synchronization → `Books in the cloud`, or `Removed books` while no cloud is in use.
- **Import** (owner decision, 2026-12-27; LIB-017). The system picker takes one or more files, and the library stays open: no book opens by itself. While the files are read, one at a time, a notice (§6.7) says `Importing book…` or `Importing book 2 of 5…`. Then a toast counts the result: `3 books added to the library.`, `1 book was already in the library.`, or both. If a file fails, the notice is an error that stays until `Dismiss`: for a single file, the reason and `Nothing was added to the library.`; for several, what was added, `2 files were not imported:` and one line per file with its name and reason. A long list scrolls inside the notice, and `Dismiss` stays in view. Focus returns to the import button.
- Empty state: *Nothing but the book. Import an EPUB to begin.* IT: *Nient'altro che il libro. Importa un EPUB per iniziare.*

### 6.7 Notices

There are three kinds, chosen by what the reader must do ([calm technology](../references/calm-technology.md)):

| Kind | When | Look and behaviour |
|---|---|---|
| **Toast** | An event the reader caused: a highlight deleted, an export saved | One line at the top, an optional action (`Undo`), dismissed by the next page turn or after 6 s; the 6 s wait while the pointer or the keyboard is on the toast (WCAG 2.2.1). `role="status"`. For a removed highlight the removal is committed when the toast ends (§6.4). |
| **Banner** | A lasting state that needs action: sync paused, a file unavailable | Stays until resolved or dismissed. In the library, or in the reader only if data is at risk (D1). `role="status"` or `role="alert"`. |
| **Dialog** | A decision that cannot be undone: removing from the synchronized library, resolving a conflict | Modal and titled. The destructive action is named by its result and uses `chrome.danger` with its label. Cancel is always present. |

A toast or banner is drawn as a card: a 1 px `page.ink-muted` edge (E-ink: 1.5 px black), 16 px corners, no shadow. A toast fades in over `motion.toast` (§7).

Conflict review (UX-010) is the version review dialog (§6.7): it shows every version side by side and never picks one silently (P3).

- **Dialog anatomy.** Every decision that cannot be undone is one modal `<dialog>` with the same shell. It is named and described (`aria-labelledby`, `aria-describedby`), `Cancel` comes first in the DOM and holds the focus when the dialog opens, and the confirming button repeats the verb of the action in `chrome.danger`. Escape and Back close that dialog and nothing else. While the action is pending, the close, Escape and a repeated activation are all held, so a decision cannot be taken twice; when the dialog closes, the focus goes back to the row that opened it, or to the next visible one when that row is gone.
- **When the position review appears** (owner, 2026-12-25). Only when another device has a position this device has not asked about yet, at another place, and not read before this device's own last reading. `Use this position` and `Keep this device’s position` both answer it: it comes back only when another device reads on. `Cancel` answers nothing. Read times only spare the question; they never choose a position (SYN-016).
- **Review anatomy.** The three reviews — the reading position, the highlight and the chosen version — are modal dialogs of that same shell, so a reader learns one pattern. Each is titled by what it decides: `Resume reading`, `Resolve this highlight`, `Choose a version`. The alternatives are radio rows of at least 48 px with nothing preselected; the position review offers `Use this position`, disabled until a choice is made, beside `Keep this device’s position` when the device holds a position of its own and `Start from the beginning` when it holds none, and the version reviews confirm with `Use this version`. The technical identifiers (CFIs, operation ids, head sets) stay inside a `<details>` disclosure, and loading or failure is reported inside the dialog in a `role="status"` line, never as a toast over the page.
- **Recorded gap (OQ-25).** This file had no review-dialog anatomy before this increment: the three reviews were inline panels and their headings, choices and focus rules were unspecified. The rules above are the canon from now on, and the spec's open question OQ-25 is closed by them.

### 6.8 Sync settings (UX-009)

These are plain form pages reached from the library, using chrome tokens only. Synchronization has a page of its own inside Settings (owner decision, 2026-12-27); the sync details say the state in the library and `Synchronize now` is the sync cloud alone (§6.2, §6.6). No branding of the providers beyond their names.

**Settings** (owner decision, 2026-12-18; UX-017). The gear in the library header opens one full-screen page with a back action, three sections and two last rows, in order: `Synchronization` (one row that opens the Synchronization page below), `Export` (the vault folder and a menu each for `Book note`, `Book map` and `Quotes`; owner decision, 2026-12-27) and `Display` (one checkbox row, `E-ink mode`, with what it does under it; owner decision, 2026-12-28, §8.1), then `Send feedback` and `Support the project` (owner decisions, 2026-12-29). The vault folder is chosen with the system picker and shown by its name or `Not chosen`; the other folders are paths inside it, in the menus, which wait for the vault. Templates are textareas at least 64 px high with an expandable `Placeholders` list (each placeholder with one line saying what it gives; the list placeholders `{{authors}}` and `{{genres}}` and the `|link` modifier are shown with a two-line example, OBS-010), inline validation that names the problem, and `Reset to default`. Everything saves as you type, with no Save button, and nothing here is synchronized.

**Export (built 2026-12-25, menus 2026-12-27; UX-017).**

- **Export section (owner decision, 2026-12-27; UX-017).** It follows `Synchronization` and replaces the three sections of 2026-12-25. It holds what every export shares, `Vault folder`: a read-only field showing the folder's name or `Not chosen`, with `Choose`. Under it, one two-line Row with a forward chevron opens the menu of each export: `Book note`, `Book map`, `Quotes`.
  - **Waiting for the vault.** Until a vault is chosen, the Row of an export that writes to it is disabled: `chrome.disabled`, `Choose the vault folder first` under the name, and no chevron, because in E-ink the disabled colour is black too. Choosing the vault enables the Rows in place. On iPhone, iPad and Android the quotes open the share sheet, so their Row never waits. A vault that is gone keeps the Rows; it is chosen again above them. Where no vault can be granted, one muted sentence replaces the field and the Rows open the templates.
  - **Row detail.** Where the export goes: its folder, or the vault's name; `Needs a folder` for a map without one; `Opens the share sheet` for shared quotes; `A value needs correcting` when its menu holds a refused value.
  - **Menus.** Levels of the same page, never a second dialog: `Back`, the name as title, then the form. Back and Escape return the focus to the Row. An export that lacks only its own folder opens its menu directly; one that lacks the vault opens Settings at this section. One menu at a time keeps the page short ([progressive disclosure](../references/nielsen-progressive-disclosure.md), [Hick](../references/hicks-law.md)).
- **Export forms.** Each field is a label, a control with a 1 px `page.ink-muted` edge and `radius-control` corners, a muted 14 px hint, and, when the value is refused, one `role="alert"` line in `chrome.danger` that names the problem under a `chrome.danger` edge (E-ink: black, 2 px edge). A refused value stays in the field and is not stored; the last valid one stays in effect. Folders are typed or chosen. A typed folder completes from those the vault has (owner decision, 2026-12-26): while the field has the focus, a list floats under it on `page.card` with a 1 px `page.ink-muted` edge (E-ink: black) and `radius-control` corners, no shadow, with rows of 48 px and at most four and a half in view. It offers one level at a time, names that begin with the text first, and a folder typed or picked in full offers the ones inside it. Arrow keys move, Enter picks, Escape or leaving the field closes only the list. On Android the field scrolls to the top when the list opens, clear of the on-screen keyboard; iOS does this by itself. Template text is 14 px, and 16 px on iOS, which zooms the page into smaller fields. A new folder can still be typed; with nothing to offer there is no list. `Choose` is left out where the platform cannot place a chosen folder inside the vault. `Placeholders` is closed at first. `Reset to default` restores all the templates of the menu at once, with no confirmation, and becomes `Undo reset` until something is typed ([Raskin](../references/raskin-humane-interface.md)).
- **Book note menu.** `Notes folder` (empty means the vault itself), `Covers folder` (empty exports none), `Note title template`, `Note template`, `Highlight template` (owner decision, 2026-12-28; its hint says that a change reaches an existing note at its next export). The last one has a placeholder list of its own, `Highlight placeholders`, with the `{{#note}}` example.
- **Book map menu.** `Canvas folder` (`Export map saves here, and needs a folder.`), `Covers folder` (`Leave empty for a map without a cover.`), `Canvas title template`.
- **Quotes menu.** `Quotes folder` (empty means the notes folder), `Quote title template`, `Quote template`. On iPhone, iPad and Android the folder gives way to the line `On iPhone, iPad and Android a quote opens the share sheet.`; a computer does not show it.
- **Gear.** The `Settings` icon button (§5.1, gear, 24 px in a 48 px circle) is the third header button of the library, after `Synchronization` and import. It is not in the reader or in any other layer. It is disabled (`chrome.disabled`, never opacity) while a resume review or a lifecycle confirmation is pending, a book is opening or the reader is closing, as `View` is. It opens the page in the Folder screen pattern (§6.6): one full-screen modal on `page.sheet`. The browser preview shows the gear and the page too.
- **Page.** At the top, a back-chevron icon button named `Back` with, beside it on the same line, `Settings` in the page serif (24 px, semibold) and, under them, one muted 14 px line: `These settings stay on this device.` A 1 px `page.rule` follows, then the `Synchronization` row and the export sections. Inline padding is `space.4`. Back returns to the library and focus goes to the gear. Download toasts and errors raised while the page is open are drawn inside it, because the modal makes the rest of the screen inert.
- **Section label.** For example `Books`, in `type.chrome` small (0.875 rem), weight 600, `chrome.text-muted`, in sentence case, as in the 2026-12-27 mockups (it was uppercase before). 1.25 rem above and `space.1` below. It is a heading, not a control.
- **Two-line Row** (a Row of §5.1 with a detail line). Full width, at least 48 px (`target.min`), `radius.control`, `space.3` vertical and `space.4` inline padding. Line one is `type.chrome` in `chrome.text`; line two is `type.chrome` small in `chrome.text-muted`, `space.1` below it. Text wraps, never truncates, so Italian and 200 % text keep both lines whole. A Row that opens something ends with a **forward chevron**; a Row that only reports has no chevron, no pressed state and no focus stop. Pressed is `chrome.pressed`; focus is `chrome.focus`, inset.
- **Forward chevron.** A trailing 24 px line icon: the back chevron mirrored, 1.5 px stroke (E-ink 1.9 px), `currentColor` in `chrome.text-muted`, vertically centred at the trailing edge. It is decorative: the Row carries the accessible name.
- **Feedback row** (a two-line Row with a chevron, after the sections, under a rule of its own and without a section label; owner decision, 2026-12-29). `Send feedback`, and `Opens an email to apps@paolosantucci.com` under it: the address is always in view, because not every system says when it has no email app. The email has room to write, then a line that says what the facts under it are for, then the version, the system and the device. It never names a book. When no app opened, one `role="alert"` line under the row gives the address. The browser preview leaves the row out.
- **Support row** (a two-line Row with a chevron, last on the page, under the feedback row; owner decision, 2026-12-29). `Support the project`, and `Opens Ko-fi in the browser` under it. It is a Row like the others: no colour, no logo of Ko-fi, no image loaded from it, and minima never asks for a donation anywhere else. When the browser did not open, one `role="alert"` line under the row gives the address. The browser preview leaves the row out.
- **Synchronization row** (a two-line Row with a chevron, first on the page; it opens the Synchronization page). Line two says the service and the last success, `Dropbox, synchronized today at 14:12`, or `Not connected`, or what the reader is needed for. Nothing is drawn there until the settings have been read, so `Not connected` never flashes first.

**Synchronization page** (owner decision, 2026-12-27; it replaces the provider row, the setup sub-page, the removed books level and the cloud content level; [mockups](../references/mockups/sync-menu-paper.png)). A level of the same dialog, never a second one: `Back`, the title, then in this order:

1. **State:** the same cloud, sentence and line as the sync details (§6.6), with the one action that answers it. There is no `Synchronize now` here: the sync cloud is the only way to start a run. Before a cloud is set up it says what one is for instead: `Read on more devices`.
2. **Books:** one Row, `Books in the cloud`, with the counts. While no cloud is in use the Row is `Removed books`, drawn only when there are any.
3. **Services:** one Row per cloud minima can use, from the list in `sync-services.ts`. The one in use has a check, `aria-current` and `In use · ` with its place, and opens its own page; any other opens its connect page. Under them, `One at a time. If you change it, your books stay on this device.` With none in use the label is `Choose a service` and there are no checks. A new cloud is one more Row and its connect page; nothing else on the page changes.
4. **Technical details**, closed and last: the three outcomes, the materialization lines, the last success, and the copies in the cloud never checked, each with `Verify remote copy`.

- **Trust in the state.** `In use` is said only for a provider that is verified, active and has a consent recorded for its own destination. A row left by a disconnect or a failed verification is not in use; a missing or refused sign-in, or a missing consent, keeps the service in use and shows as the state with its action. Dropbox's root `/` is never shown: its place is `minima’s folder, in Apps`; a WebDAV address loses scheme, trailing slash and user info. If the settings cannot be read, the page says so and offers no service.
- **Service page.** Title: the service. `In use`: folder and last time, `Sign in again`, and for WebDAV `Change folder` (Dropbox gives minima one folder). `What passes through here`: the five categories (§10). Last, `Disconnect Dropbox`, a **danger text button** (text only, no border or fill, `chrome.danger` with weight 600, 48 px target, `chrome.pressed` on press; in E-ink bold black, inverted on press), with one muted note that the books stay.
  - **Confirmation.** Disconnect asks first, in a Dialog (§6.7): title `Disconnect Dropbox?`, body `Your books, highlights and notes stay on this device. Nothing is deleted from the sync folder.`, a confirming `Disconnect` in `chrome.danger` and `Cancel`, which has focus first. Closing it leaves the provider connected and returns the focus to Disconnect. Confirming returns to the Synchronization page.
  - **Failure.** If the provider cannot be disconnected, a `role="alert"` line under Disconnect says `Couldn’t disconnect. Nothing was changed.` and the focus goes to Disconnect. When only its stored credential could not be deleted, the Synchronization page says under the services `Disconnected. The saved sign-in couldn’t be deleted from secure storage, but minima no longer uses it.`
- **Connect page** (`Connect Dropbox`, `Connect WebDAV`). Only the fields this service needs, then the five-category disclosure, always visible before `Connect`, and `Nothing is sent until you tap Connect.` When another cloud or folder is in use, the first line names what this one takes the place of; `Connect` then switches, with no second question. The **sign-in page** has the fields of the sign-in alone.
- **Waiting.** While a connection is under way the page shows only what it waits for and `Cancel`; it goes on by itself. `Cancel` works for as long as the page is shown, also when the browser part is over and the service does not answer. It brings the form back at once; a connection made before the cancel arrived is then shown as connected. Failure brings the form back with a `role="alert"` line; the secret fields are empty.
- **Books in the cloud** (LIB-013, LIB-018, LIB-019). Under the title, `As of the last synchronization` with its time. Lists in title order, each with a small cover: `Not on this device`, `Also on this device` and `Removed from the library`, with their counts. A removed book has `Restore` and, for a cloud that answers, `Delete forever`, or `Files deleted from the cloud` once done; two or more get one danger text button for all. Last, `If something is wrong`, the danger text button `Start over from this device` and one muted note. When another device started the cloud over, a section above the lists offers the two ways to join again. With nothing removed and no cloud, one muted note says `No removed books.`
  - **Restore** asks no confirmation: it applies at once, announces `Book restored. It will appear on all devices after the next synchronization.`, and moves the focus to the next `Restore` or to `Back`. When it fails the row stays, a `role="alert"` line says `Couldn’t restore. Nothing was changed.` and the focus returns to that `Restore`.
  - **Cleanups** ask in a Dialog (§6.7) that says what is lost, with counts where the device knows them. While one runs every control is disabled, Back and Escape hold, and a status line says `Working on the cloud… Keep minima open.` with `Cancel` under it. The end is a status line, or an alert that begins `Not finished.` and gives the reason; the focus goes to `Back`.
  - **Unread list.** If the lists could not be read, an alert says `The list couldn’t be read. Open this page again to retry.` and nothing can be deleted on the word of an older list.
- **Preview.** In the browser preview the Settings page shows `Synchronization is available in the minima app, not in this preview.` in place of the row: no page behind it and no native call.
- **Back and Escape** close exactly one layer, topmost first: a Dialog, then one level of the page at a time, and the focus returns to the Row that opened it. While a connection, a disconnect or a cleanup is under way they close nothing, so the progress stays; the page's own `Cancel` is the way out. Android Back follows the same order (§9.3).
- **Open questions closed.** The removed books list, its empty state and its focus rule (OQ-19, OQ-25) are defined above. Nothing here is verified on a device or against a live provider.
- **Motion.** The page and its levels appear without a transition in every appearance (§7).

## 7. Motion

| Token | Paper and Night | Reduced motion | E-ink |
|---|---|---|---|
| `motion.controls` (controls and panels appear or hide) | 120 ms fade in, 80 ms fade out, ease-out | 0 | 0 |
| `motion.page-turn` | The engine's short horizontal slide, which shows direction | instant | instant |
| `motion.toast` | 120 ms fade | 0 | 0 |

The page-turn slide is the paginator's own 300 ms animation, switched on with its `animated` attribute; a turn asked for while it runs is ignored. Reduced motion is read live, so it takes effect in an open book. There's no other motion: no bounce, parallax, spinners on the page, or animated progress. Busy states are text ("Opening book…").

## 8. E-ink mode

minima's Android build is also used on e-ink devices; the owner's test device is a Bigme with a Kaleido colour panel, with a monochrome look (owner decision 5). E-ink is a full mode with colours of its own, not a filter ([e-ink displays](../references/eink-displays.md), [Readwise Reader](../references/readwise-reader.md), [KOReader](../references/koreader.md)).

### 8.1 Turning it on

- The reader turns it on in Settings, `Display`, on any platform (owner decision, 2026-12-28). It belongs to the device, not to the book, so it is not in the Appearance panel. It applies at once, and a reader who had chosen the former E-ink appearance has it on.
- minima does not detect e-ink screens and suggests nothing (owner decision, 2026-12-28, which replaces the allow-list of 2026-12-17). Android has no API for it, and a list of makers and models would always be behind the devices on sale.

### 8.2 What changes

| Area | E-ink rule |
|---|---|
| Colours | Only `#000000` and `#FFFFFF` in the chrome and on the page (§4.1); Night swaps them, and wherever this file says black on white in E-ink, Night there is white on black. No opacity, gradients, shadows or tints anywhere. |
| Shapes | Rounded like the other appearances (the panel's resolution draws curves cleanly). Edges that separate surfaces are 1.5 px black, since E-ink has no second paper tone. |
| Highlights | 2 px underline, no tint (§4.2). |
| Selected text | Inverted, not the system's pale tint: a tint is a grey, which a fast refresh drops, and the selection would seem not to move (owner report, 2026-12-28). |
| Motion | None (§7). Controls, panels and page turns change in one frame. |
| Layout | Pages only. Scroll isn't offered. The Appearance panel is in pages too (§6.5). |
| Pressed and selected state | Instant inversion (black fill, white text and icon), so the reader sees the tap register even while the panel is slow. |
| Volume keys | On by default (owner decision 7). |
| Images | Unchanged. The panel's own rendering decides how they look. |
| Long lists | The book map and other long lists are **paged, not scrolled**. A page ends on a whole item, never half of one. Under the list: a plain ‹ and › (page serif, 48 px targets, no border, no rule above) around `Page 1 of 11`. A button that can't be used is hidden, its space kept, never dimmed, since E-ink has no greys. Volume keys turn list pages too. |

### 8.3 Refresh

A WebView cannot choose the panel's waveform. minima does what helps any waveform: each page turn repaints the whole page in one frame, and nothing changes on screen between page turns except the status line once per page. Forcing a full refresh every N pages needs vendor APIs and is an open point (§13), not an MVP promise.

## 9. Interaction

### 9.1 Tap zones (UX-011, UX-012)

| Preset | Back | Forward | Controls |
|---|---|---|---|
| **Edges** (default) | Leading 18% of the visible page | Trailing 18% | Centre |
| **Forward anywhere** (owner decision 13) | Leading 18% | Everything else | Top 15% band across the full width |

- "Leading" and "trailing" follow the publication's reading direction, so they're mirrored for right-to-left books.
- While controls are open, a tap on the page closes them. It never turns a page.
- **A tap on a highlight opens the annotation bar (§6.4), in both presets, and never turns a page** (owner decision, 2026-12-18). Highlighted text is therefore not a turn zone, even inside the forward area; a tap beside it still turns.
- These are two presets, not a gesture editor (NG3). Zone sizes are a baseline and get tuned on physical devices (UX-012).

### 9.2 Swipes

A horizontal swipe turns the page in the reading direction. Swipes that start within the system gesture inset (24 CSS px from either side edge of the window) are left to the OS ([mobile platforms](../references/mobile-platforms.md)): that gesture's touch events never reach the page, so it neither drags nor turns it and cannot mark the end of the book.

A drag of 50 CSS px or more turns the page when the finger lifts, however slowly it ends and even if it wobbles back a little; bringing the finger back 20 px or more leaves the decision to where the page stands. A shorter flick turns by its speed. A turn is final: nothing slides the old page back in.

**Scroll layout.** The finger, the wheel and the scrollbar move the text freely, and there is no swipe. A tap in a turn zone, a page key or a volume key scrolls one screen and keeps the last two lines in view. Each chapter scrolls on its own. At its end, scrolling on (a new gesture of 50 CSS px or more, started when the end was already on screen) opens the next chapter at its start; at its start, scrolling back opens the previous one at its end. The scroll that arrives at the end never leaves the chapter. Reaching the end of the book by scrolling does not mark it as finished; a forward tap or page key there does.

### 9.3 Keys

| Key | Action |
|---|---|
| → / PageDown / Space / Volume down | Next page (mirrored arrows for right-to-left books) |
| ← / PageUp / Shift+Space / Volume up | Previous page |
| ↓ / ↑ | Scroll layout only: three lines down or up; a new press at the chapter's end or start goes to the next or previous chapter |
| Enter on the page, Escape | Show or hide controls; Escape closes the topmost panel first |
| Tab | Moves through the controls when they're shown; focus never lands in hidden chrome |
| H / N | With a selection or highlight active: highlight, or highlight and open the note sheet (§6.4) |

**Volume keys** are taken only while they can turn something: the page, or the pages of the E-ink book map. In the library and under any other sheet or panel they change the volume.

**The focus ring follows the keyboard** (owner, 2026-12-25). Opening a screen moves the focus to its first control, and WebKit would draw `chrome.focus` there even after a tap. The ring is drawn only while the last input was a key, as [WCAG 2.2](../references/wcag-22.md) asks for keyboard use; it is there from the start, before any input. The focus itself always moves.

## 10. Copy and localization

- UI languages: **English and Italian** (owner decision 17). Docs stay in English.
- The interface follows the device language, read once at start: the first of the preferred languages minima is written in, and English when there is none. There is no language setting in the app.
- Every text the interface shows or speaks has an English and an Italian entry in a string catalog: `src/lib/strings.ts` (library, Settings, annotation tools), `src/lib/reader-strings.ts`, `src/lib/sync/sync-strings.ts` and `src/lib/export-strings.ts`. The catalogs hold the current wording of every string; the lists below record the approved wording by date.
- Italian vocabulary: *servizio* for the sync provider, *dati di accesso* for the credential, *registro* for the journal, *cartella di sincronizzazione* for the sync folder, *evidenziazione* for a highlight. The short sync states are `Sync disattivata`, `Sincronizzazione…`, `Mai sincronizzato` and `Sincronizzato`.
- Not translated: the reader's own templates and what they export, book content, and technical errors outside the closed error lists.
- Italian uses the informal *tu*, sentence case and the decimal comma, and keeps the same calm voice. For example, *Riprendi da dove eri rimasto* is fine, while *Bentornato!* is not.
- All counts use ICU plural rules (`1 page` / `8 pages`, `1 pagina` / `8 pagine`). Times use `h` and `min` in both languages.
- Italian strings run about a quarter to a third longer. Every label must wrap or truncate gracefully at the 48 px target. Test the toolbar and the appearance panel in Italian on the smallest supported phone.
- Book titles and authors are shown as plain text in the book's language with `lang` set, never translated.
- Library grid and series folder strings (2026-12-19): `Close` / `Chiudi`, `Back` / `Indietro`, `Order` / `Ordine` (visually hidden), `Unknown author` / `Autore sconosciuto`, `Unknown year` / `Anno sconosciuto`, `Library · 1 book` / `Libreria · 1 libro`, `Library · N books` / `Libreria · N libri`, `1 book` / `1 libro`, `N books` / `N libri`, `1 book in your library` / `1 libro nella tua libreria`, `N books in your library` / `N libri nella tua libreria`, `Book N` / `Libro N` (a fractional position takes the language's decimal separator: `Book 1.5` / `Libro 1,5`).
- Library and export strings (2026-12-18): `Settings` / `Impostazioni`, `View` / `Vista`, `Group by` / `Raggruppa per`, `Sort by` / `Ordina per`, `Author` / `Autore`, `Publication year` / `Anno di pubblicazione`, `Title` / `Titolo`, `Publication date` / `Data di pubblicazione`, `Ascending` / `Crescente`, `Descending` / `Decrescente`, `Not on this device` / `Non su questo dispositivo`, `Export quote` / `Esporta citazione`, `Export map` / `Esporta mappa`, `Quote saved` / `Citazione salvata`, `Export…` / `Esporta…`, `Remove downloaded copy` / `Rimuovi la copia scaricata`, `Clear highlights and notes` / `Cancella evidenziazioni e note`, `Remove from library` / `Rimuovi dalla libreria`, `Removed books` / `Libri rimossi`, `Restore` / `Ripristina`, `Mark as finished` / `Segna come letto`, `Mark as unfinished` / `Segna come da leggere`, `42% read` / `Letto al 42%`, `finished` / `letto`, `On this device` / `Su questo dispositivo`.
- Remote shelf and download strings (2026-12-20, revised 2026-12-22). Accessible-name fragments: `not on this device` / `non su questo dispositivo`, `downloading, 40%` / `download in corso, 40%`, `downloading` / `download in corso`, `download failed` / `download non riuscito`. On the cover: `40%` / `40%`. Notices: `Download cancelled` / `Download annullato`; `Another book is downloading. Try again when it finishes.` / `È in corso il download di un altro libro. Riprova quando è finito.`; `This book isn’t on this device yet. Connect to download it.` / `Questo libro non è ancora su questo dispositivo. Connettiti per scaricarlo.`; `This book can’t be downloaded yet. Synchronize on a device that has it.` / `Questo libro non si può ancora scaricare. Sincronizza da un dispositivo che ce l’ha.`; `This book can’t be opened. It’s protected or damaged.` / `Questo libro non si può aprire. È protetto o danneggiato.`; `Storage is busy. Start a fresh action.` / `L’archivio è occupato. Ripeti l’azione.`
- Settings and synchronization strings (2026-12-23). In the app since 2026-12-25: `Settings` / `Impostazioni`, `These settings stay on this device.` / `Queste impostazioni restano su questo dispositivo.`, `Synchronization` / `Sincronizzazione` (section label and sub-page title), `Not connected` / `Non connesso`, `Connected · its own folder in Dropbox (Apps)` / `Connesso · una cartella dedicata in Dropbox (Apps)`, `Connected · <host/path>` / `Connesso · <host/path>`, `<provider> · connect again to synchronize` / `<provider> · connettiti di nuovo per sincronizzare`, `Not verified yet. Synchronize to check the connection.` / `Non ancora verificato. Sincronizza per controllare la connessione.`, `The last synchronization didn’t work.` / `L’ultima sincronizzazione non è riuscita.`, `Authorization is needed. Connect again to continue.` / `Serve un’autorizzazione. Connettiti di nuovo per continuare.`, `Your approval is needed before minima can synchronize.` / `Serve la tua approvazione prima che minima possa sincronizzare.`, `Secure storage isn’t available on this device.` / `L’archivio sicuro non è disponibile su questo dispositivo.`, `Last synchronized` / `Ultima sincronizzazione` (row title), `Today at 14:12` / `Oggi alle 14:12`, `<date and time>` in the device's date style (no prefix), `Not yet synchronized` / `Non ancora sincronizzato`, `9 books, 2 not on this device` / `9 libri, 2 non su questo dispositivo` (the second clause is left out when it is 0, and the count follows the plural rule above), `Disconnect` / `Disconnetti`, `Disconnect Dropbox?` / `Disconnettere Dropbox?`, `Your books, highlights and notes stay on this device. Nothing is deleted from the sync folder.` / `Libri, evidenziazioni e note restano su questo dispositivo. Dalla cartella di sincronizzazione non viene eliminato nulla.`, `Cancel` / `Annulla`, `Can’t be read` / `Non leggibile`, `Synchronization is available in the minima app, not in this preview.` / `La sincronizzazione è disponibile nell’app minima, non in questa anteprima.`, `Couldn’t disconnect. Nothing was changed.` / `Impossibile disconnettere. Non è stato modificato nulla.`, `Disconnected. The saved sign-in couldn’t be deleted from secure storage, but minima no longer uses it.` / `Disconnesso. Impossibile eliminare i dati di accesso salvati dall’archivio sicuro, ma minima non li usa più.` The setup form's own labels are in `sync-strings.ts`.
- Synchronization page and sync details strings (2026-12-27), which replace the provider row, sub-page and review list strings of 2026-12-23 and 2026-12-24 where they differ: `Read on more devices` / `Leggi su più dispositivi`, `Choose a service` / `Scegli un servizio`, `Books` / `Libri`, `Services` / `Servizi`, `Books in the cloud` / `Libri nel cloud`, `In use · …` / `In uso · …`, `Sign in again` / `Accedi di nuovo`, `Change folder` / `Cambia cartella`, `What passes through here` / `Che cosa passa da qui`, `Nothing is sent until you tap Connect.` / `Niente parte finché non tocchi Connetti.`, `Everything is synchronized` / `Tutto sincronizzato`, `Changes to send` / `Modifiche da inviare`, `Two choices for you` / `Due scelte per te`, `Synchronization is off` / `Sincronizzazione disattivata`, `Manage synchronization` / `Gestisci sincronizzazione`. The catalogs hold the full set; no word of the sync machinery (journal, capture, revision) is used outside `Technical details`.
- Sync disclosure, version 4 (2026-12-22). Five categories, in this order, as the connect disclosure and the switch confirmation list them: `Library metadata` / `I metadati della libreria`, `Highlights and notes` / `Le evidenziazioni e le note`, `Per-device reading progress` / `I progressi di lettura di ogni dispositivo`, `Referenced EPUB files` / `I file EPUB collegati`, `Cover images of your books` / `Le copertine dei tuoi libri`. Vocabulary: the *sync folder* is the place, *minima’s copy in the sync folder* is the object minima puts there; the disclosure never says that minima lists the folder, finds files in it or uploads a copy when a file disappears, because minima does none of these (the folder is minima’s own storage). Version 4 replaces version 3: its re-upload and folder-discovery sentences are gone. The cover images are named here because consent comes before sending; they are sent only once the cover increment is built.
- E-ink mode and paragraph strings (2026-12-28): `Display` / `Schermo`, `E-ink mode` / `Modalità e-ink`, `Text` / `Testo`, `Page` / `Pagina`, `Page turning` / `Cambio pagina`, `Paragraph spacing (as in the book)` / `Spazio tra i paragrafi (come nel libro)`, with `none` / `nessuno` or the value in place of the words in brackets.
- Feedback strings (2026-12-29): `Send feedback` / `Invia feedback`, `Opens an email to <address>` / `Apre un’email a <address>`, `No email app opened. You can write to <address>.` / `Non si è aperta nessuna app per le email. Puoi scrivere a <address>.`; in the email `Feedback on minima` / `Feedback su minima`, `These lines help to understand a problem. You can delete them.` / `Queste righe aiutano a capire un problema. Puoi cancellarle.`
- Support strings (2026-12-29): `Support the project` / `Sostieni il progetto`, `Opens Ko-fi in the browser` / `Apre Ko-fi nel browser`, `The browser did not open. The page is <address>.` / `Il browser non si è aperto. La pagina è <address>.`
- Layout and volume key strings (2026-12-25), in `src/lib/reading-strings.ts`: `Layout` / `Disposizione`, `Pages` / `Pagine`, `Scroll` / `Scorrimento`, `Not available in E-ink` / `Non disponibile in E-ink`, `Volume keys turn pages` / `Cambia pagina con i tasti volume`.
- Removal, book actions and conflict strings (2026-12-24). In the app since 2026-12-25: `Remove “<title>” from the library on all devices?` / `Rimuovere “<title>” dalla libreria su tutti i dispositivi?`, `Your highlights and notes stay. You can restore it in Settings → Synchronization.` / `Evidenziazioni e note restano. Puoi ripristinarlo in Impostazioni → Sincronizzazione.`, `Remove` / `Rimuovi`, `Book removed. You can restore it in Settings → Synchronization.` / `Libro rimosso. Puoi ripristinarlo in Impostazioni → Sincronizzazione.`, `Removed` / `Rimosso`, `Resolved` / `Risolto`, `This book was removed from the library. Restore it in Settings.` / `Questo libro è stato rimosso dalla libreria. Ripristinalo in Impostazioni.`, `Two choices waiting` / `Due scelte in attesa` (on the sync line since 2026-12-27)
- Review strings (2026-12-24). In the app since 2026-12-25: `Resume reading` / `Riprendi la lettura`, `Resolve this highlight` / `Risolvi questa evidenziazione`, `Choose a version` / `Scegli una versione`, `Use this position` / `Usa questa posizione`, `Keep this device’s position` / `Mantieni la posizione di questo dispositivo`, `Start from the beginning` / `Inizia dall’inizio`, `Use this version` / `Usa questa versione`, `Cancel` / `Annulla`, `Position saved` / `Posizione salvata`, `42% through the book` / `42% del libro`, `Loading review…` / `Caricamento revisione…`, `The review could not be completed. Start a fresh review.` / `Non è stato possibile completare la revisione. Inizia una nuova revisione.`, `Choose where to continue. No position is preselected.` / `Scegli da dove continuare. Nessuna posizione è preselezionata.`, `Checking the selected position…` / `Controllo della posizione selezionata…`, `The position could not be adopted. Start a fresh review.` / `Non è stato possibile adottare la posizione. Inizia una nuova revisione.`, `Choose one alternative. Nothing changes until you confirm.` / `Scegli un’alternativa. Nulla cambia finché non confermi.`, `Resolving…` / `Risoluzione…`, `Delete the highlight` / `Elimina l’evidenziazione`, `This alternative deletes the highlight.` / `Questa alternativa elimina l’evidenziazione.`, `Keep version <n>` / `Mantieni la versione <n>`, `This device` / `Questo dispositivo`, `Another device` / `Un altro dispositivo`, `Device <n>` / `Dispositivo <n>`, `Read <time>` / `Letto <time>`.
- Removed books and Settings placeholder strings (2026-12-24). In the app since 2026-12-25: `No removed books.` / `Nessun libro rimosso.`, `Book restored. It will appear on all devices after the next synchronization.` / `Libro ripristinato. Comparirà su tutti i dispositivi dopo la prossima sincronizzazione.`, `Couldn’t restore. Nothing was changed.` / `Impossibile ripristinare. Non è stato modificato nulla.`.
- Export strings (2026-12-25), all in `src/lib/export-strings.ts`: `Save to vault` / `Salva nel vault`, `Vault folder` / `Cartella del vault`, `Not chosen` / `Non scelta`, `Notes folder` / `Cartella delle note`, `Covers folder` / `Cartella delle copertine`, `Note title template` / `Modello del titolo della nota`, `Note template` / `Modello della nota`, `Choose` / `Scegli`, `Placeholders` / `Segnaposto`, `Reset to default` / `Ripristina predefiniti`, `Undo reset` / `Annulla ripristino`, `Share note…` / `Condividi nota…`, `Set it up in Settings` / `Da configurare nelle Impostazioni`, `As text and a Markdown file` / `Come testo e file Markdown`.
- Import strings (2026-12-27): `Importing book…` / `Importazione del libro…`; `Importing book 2 of 5…` / `Importazione del libro 2 di 5…`; `3 books added to the library.` / `3 libri aggiunti alla libreria.`; `1 book was already in the library.` / `1 libro era già nella libreria.`; `2 files were not imported:` / `2 file non sono stati importati:`; `Nothing was added to the library.` / `Non è stato aggiunto nulla alla libreria.`
- Book map export strings (2026-12-25): `Export map` / `Esporta mappa`, `Book map` / `Mappa del libro`, `Canvas folder` / `Cartella dei canvas`, `Canvas title template` / `Modello del titolo del canvas`. Toasts: `Map saved` / `Mappa salvata`, `Map updated · 3 added · 1 kept as you edited it` / `Mappa aggiornata · 3 aggiunte · 1 lasciata come l’hai modificata`, `Map already up to date` / `La mappa è già aggiornata`.
- Export menu strings (2026-12-27): `Export` / `Esportazione`, `Book note` / `Nota del libro`, `Choose the vault folder first` / `Scegli prima la cartella del vault`, `Needs a folder` / `Serve una cartella`, `Opens the share sheet` / `Apre il foglio di condivisione`, `A value needs correcting` / `Un valore è da correggere`.
- Highlight template strings (2026-12-28): `Highlight template` / `Modello dell’evidenziazione`, `Highlight placeholders` / `Segnaposto dell’evidenziazione`; hint, example and errors in `src/lib/export-strings.ts`.
- Quote export strings (2026-12-25): `Quotes` / `Citazioni` (until 2026-12-27 `Quote export` / `Esportazione citazioni`), `Quotes folder` / `Cartella delle citazioni`, `Quote title template` / `Modello del titolo della citazione`, `Quote template` / `Modello della citazione`.
- Synchronized books lifecycle strings (2026-12-24). In the app since 2026-12-25: `Download this book?` / `Scaricare questo libro?`, `Download this book to this device? You can then read it offline.` / `Scaricare questo libro su questo dispositivo? Potrai poi leggerlo offline.`, `Confirm download` / `Conferma download`, `Download the book again?` / `Scaricare di nuovo il libro?`, `Download the book file again? Your highlights, notes and reading history stay on this device.` / `Scaricare di nuovo il file del libro? Evidenziazioni, note e cronologia di lettura restano su questo dispositivo.`, `Confirm redownload` / `Conferma nuovo download`, `Verify the remote copy?` / `Verificare la copia remota?`, `Check that minima’s copy in the sync folder is intact? Nothing is downloaded or deleted, and your library is not synchronized.` / `Controllare che la copia di minima nella cartella di sincronizzazione sia intatta? Nulla viene scaricato o eliminato e la tua libreria non viene sincronizzata.`, `Confirm verification` / `Conferma verifica`. Eviction has no confirmation to word (§6.6).

## 11. Accessibility checklist

- [ ] Body ink ≥ 7:1 and every other text ≥ 4.5:1 in Paper, Night and E-ink (§4.1).
- [ ] Control borders, focus rings and highlight marks ≥ 3:1 (§4.2, §5).
- [ ] Every control ≥ 48 × 48 CSS px with spacing (UX-014).
- [ ] No state shown by colour alone (§4.2, §5).
- [ ] `prefers-reduced-motion` and `prefers-contrast` honoured (§4.1, §7).
- [ ] The status line, the controls and every panel are reachable and labelled for TalkBack, VoiceOver and Orca. The status line announces its value and its action ("Show pages left").
- [ ] Ragged right, line spacing, colours and 200% text are available (WCAG 1.4.8). At 200% root text size labels wrap instead of overlapping, icon buttons stay 48 CSS px, and the controls and library keep every title whole (checked by an e2e at 390 px wide).
- [ ] Focus is visible and never trapped. Hidden chrome is `inert`.
- [ ] Right-to-left books mirror tap zones and arrow keys.
- [ ] Italian strings fit at the smallest width.

## 12. Implementation notes

- **One token module.** Put the appearance tables (§4.1, §5) in one TypeScript module that (a) sets CSS custom properties on the root element for the chrome and (b) builds the reader CSS passed to the engine. `src/style.css` then references only `var(--…)`. Today the same colours are hardcoded in `src/style.css` (`#f5f2e9`, `#292923`, `#20211f`, `#e7e4da`, `#aa842a`, `#d5aa40`), `src/lib/typography.ts` (`readerCSS`) and `src/lib/engine.ts` (`#e5c76a` for highlights). Naming: `--page-sheet`, `--page-ink`, `--chrome-border`, `--space-4`, `--radius-control`, `--motion-controls`, and so on. The appearance is set as `data-appearance="paper|night|eink"` on the root.
- **Preferences.** Extend `Typography` (or a sibling `Appearance` preference) with `appearance`, `followSystem`, `font: 'serif' | 'sans' | 'original'`, `align`, `layout`, `status: 'time' | 'pages'`, `runningHead`, `clock`, `battery`, `tapZones` and `volumeKeys`. Keep it device-local and normalized (UX-015, DAT-004).
- **Tests first.** Add unit tests for token contrast (compute the ratios in §4.1 and §5 from the token table), for status line formatting in EN and IT (59 → `59 min`, 60 → `1 h`, 80 → `1 h 20 min`, plurals), for preference normalization, and an E2E test that E-ink mode produces no non-black, non-white computed colours in the chrome.
- **Spec changes** this bible needs, to make in the same commit as the implementation:
  1. §4.3 table, "Reveal/hide controls" (owner decision, 2026-12-17): the status line cycles Time and Pages instead of opening controls. Controls open from the centre, keys and the screen reader. *Done with the reader controls.*
  2. §4.4 table: fonts (Literata, Atkinson Hyperlegible, Original), alignment, layout, status line mode and extras, tap zone preset, volume keys, and theme = Paper, Night, E-ink with Follow system, persisted (closes O-11's theme part). *Done with the Appearance sheet; Layout and the volume keys since 2026-12-25. The volume keys are not yet tried on a device.*
  3. UX-012: the two tap presets. *Done.*
  4. UX-016: from proposed to required, with E-ink. *Done with the appearance tokens.*
  5. LIB-003: covers move from "optional future catalog extension" to required: a cover thumbnail is made on the device and stored beside the catalog row, so catalog reads still exclude book BLOBs (LIB-004). *Library grid, typographic covers, Continue reading and the book actions menu are done; stored cover thumbnails are done (device-local cache table, owner decision 2026-12-18), and cover objects are built (LIB-016, R3): cloud cards show the cover downloaded with the library. The header's sync icon opens the sync settings and the full status, and the line under the header reads `Synced with Dropbox 2 min ago`.*
  6. §4.3 touch table: "Turn page" loses the temporary Previous and Next buttons; screen readers use accessibility actions. *Done with the reader controls: focus-only Previous page and Next page buttons.*
  7. UX-006 and UX-007: the table of contents and the highlights list become one full-screen book map with filters (§6.3); in E-ink its lists are paged (§8.2). *Done with the book map, with each chapter's first line and the card actions since 2026-12-25. Of §6.4 and §9.1 (FR-28), the deferred-commit undo is done for the book map's Delete and the bar's Remove, which share one path. The annotation bar, the note sheet and the overlap merge are built as §6.4 describes (the earliest ID kept, the cap and conflict refusals, the `Highlights merged` toast), and a tap on a highlight opens the bar. `Export quote` is built on desktop. Not built: Layout (Scroll), volume keys and the keyboard-only highlight start (the known gap in §6.4). Verified in the browser preview with a mocked native layer only; native persistence and the sync outbox are not verified.*
  8. LIB-013, UX-017 and the dialog family: increment S replaces the interim anchored book menu with the `Book actions` sheet, adds the `Removed books` row and level and the three inert export sections to Settings, and turns the resume, highlight and version reviews into one modal dialog shell (§6.6, §6.7, §6.8). *Canon only: the components land with their own tasks and nothing here is verified on a device. The open questions are recorded where they arise: the review-dialog anatomy (OQ-25) in §6.7, the Removed books list anatomy (OQ-19, OQ-25) in §6.8, and the missing canon spec slices (OQ-24) in §13.*

## 13. Open points

1. **Full refresh on e-ink.** Can the Android shell trigger a full refresh on Bigme or Boox through a vendor API, and is it worth a dependency? Until then, it's the device's own per-app refresh setting.
2. *Closed (2026-12-28): there is no e-ink allow-list (§8.1).*
3. **Justification quality.** Check rivers and hyphenation in Android WebView, WKWebView and WebKitGTK with Italian and English books. WebKitGTK needs system hyphenation dictionaries. If a WebView can't hyphenate a language, fall back to ragged right for that book.
4. **Measure calibration.** Measure the average characters per line for Literata and Atkinson at 100% and set the maximum inline size per font.
5. **Atkinson Hyperlegible Next.** Use the 2025 family instead of the original if its licence and coverage are confirmed.
6. **Night on e-ink.** Offered since 2026-12-28 (owner decision). Inverted e-ink ghosts more: check it on a device.
7. **Canon spec slices (OQ-24).** The canon has no `spec/` slices, so this file cannot carry a per-slice spec delta yet. Until `docs/canon/spec/` is bootstrapped, the changes of increment S are recorded in §6.6, §6.7, §6.8 and §10 of this file and in the spec itself, and the claims they capture are listed in the spec's §6.2.
7. **Clock and battery on the page.** They are opt-in, but they are still more than P1's "text and time left". If the owner later finds they break the clean page, remove them rather than add more.
