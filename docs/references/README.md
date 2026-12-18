# UX reference wiki

Short notes on the sources behind minima's reading and interface rules
(`.claude/docs/canon/product-vision.md`, the UI design bible in
`.claude/docs/canon/ui-design-bible.md`, and spec §4). Read this index first,
then open only the pages your task needs. The approved screen mockups, in
Paper, Night and E-ink, are in [mockups/](mockups/README.md). Each page gives the full citation,
the key ideas in our own words, and what they mean for minima.

## Pages

| Page | Source | Kind | Read it when you work on |
|---|---|---|---|
| [readwise-reader.md](readwise-reader.md) | Readwise Reader (app and docs) | proprietary: notes | The reference app. Reading view, appearance panel, e-ink mode. |
| [koreader.md](koreader.md) | KOReader | AGPL-3.0: notes only | E-ink behaviour, page-turn keys, refresh. |
| [foliate.md](foliate.md) | Foliate (GNOME) and foliate-js | GPL-3.0 app, MIT engine: notes | The reading view on Linux, what the engine can do. |
| [eink-displays.md](eink-displays.md) | E Ink waveforms and refresh (vendor and SDK docs) | mixed: notes | E-ink appearance, motion, greys, Android e-ink devices. |
| [calm-technology.md](calm-technology.md) | Weiser & Brown (1995); Case (2015) | copyrighted: notes | Status line, sync state, notices (P1, P5). |
| [csikszentmihalyi-flow.md](csikszentmihalyi-flow.md) | Csikszentmihalyi, *Flow* (1990) | copyrighted: notes | Interruptions, responsiveness, resuming (NS). |
| [raskin-humane-interface.md](raskin-humane-interface.md) | Raskin, *The Humane Interface* (2000) | copyrighted: notes | Modes, confirmations, undo, tap zones. |
| [nielsen-progressive-disclosure.md](nielsen-progressive-disclosure.md) | Nielsen (2006) | copyrighted: notes | Controls, panels, the appearance panel (NS, NG3). |
| [fitts-law.md](fitts-law.md) | Fitts (1954) | copyrighted: notes | Tap zones, touch targets, where controls sit. |
| [hicks-law.md](hicks-law.md) | Hick (1952) | copyrighted: notes | Toolbar length, number of options. |
| [bringhurst-typographic-style.md](bringhurst-typographic-style.md) | Bringhurst, *The Elements of Typographic Style* | copyrighted: notes | Measure, leading, justification, page proportions. |
| [butterick-practical-typography.md](butterick-practical-typography.md) | Butterick, *Practical Typography* | copyrighted: notes | Line length, line spacing, justification on screens. |
| [dyson-line-length.md](dyson-line-length.md) | Dyson (2004) | copyrighted: notes | Line length, paging vs scrolling, margins. |
| [paper-vs-screen.md](paper-vs-screen.md) | Delgado et al. (2018); Clinton (2019); Mangen et al. (2019) | copyrighted: notes | Why the page should feel like a page; position cues. |
| [wcag-22.md](wcag-22.md) | W3C, WCAG 2.2 | W3C document licence: notes | Contrast, targets, motion, visual presentation. |
| [mobile-platforms.md](mobile-platforms.md) | Android developer guides; Apple HIG | notes | Immersive mode, back gesture, safe areas, volume keys. |
| [reading-fonts.md](reading-fonts.md) | Literata; Atkinson Hyperlegible | OFL fonts: notes | Bundled faces and their licences. |

## By topic

- **The reading view and the status line:** readwise-reader, calm-technology, csikszentmihalyi-flow, paper-vs-screen.
- **Typography and the appearance panel:** bringhurst, butterick, dyson, reading-fonts, wcag-22 (1.4.8, 1.4.12), nielsen.
- **E-ink:** eink-displays, koreader, readwise-reader (E-ink Mode).
- **Gestures, tap zones and controls:** fitts-law, raskin, hicks-law, mobile-platforms.
- **Notices, errors and sync state:** calm-technology, raskin, the product vision's D1.
- **Accessibility:** wcag-22, mobile-platforms, reading-fonts.

## Rules for this wiki

1. **Never copy copyrighted text.** Pages for copyrighted works hold notes in
   our own words, a full citation and links. Names of principles and single
   numbers (such as "45–75 characters") are fine; passages are not.
2. **Copyleft and proprietary apps are studied, not copied.** Do not copy code,
   strings or assets from KOReader (AGPL-3.0), Foliate (GPL-3.0) or Readwise
   Reader (proprietary) into minima (MPL-2.0). foliate-js (MIT) is already a
   pinned dependency; see `docs/development.md`.
3. **Verify citations.** Each page records what was checked and when. If you
   could not confirm a detail (a DOI, a volume, a setting name), leave it out
   and say so.
4. **Keep pages current.** When you learn something new about a source while
   working (for example on a physical e-ink device), update its page in the
   same commit. Add a new page, and a row above, for any new source the
   bible or spec cites.
5. **The canon decides.** These pages explain the reasoning behind the rules;
   they do not add requirements. The order is: product vision, then the spec,
   then the UI design bible. If a page seems to conflict with them, follow the
   canon and flag the conflict.
6. **Keep pages short.** Agents read them before UX work; a page should take
   a minute to read.
