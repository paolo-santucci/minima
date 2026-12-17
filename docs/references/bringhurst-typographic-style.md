# Bringhurst, *The Elements of Typographic Style*

**Kind:** copyrighted book, notes only · **Supports:** measure, leading, justification (bible §4.3–4.4)

> Robert Bringhurst. *The Elements of Typographic Style*. Version 4.0,
> 20th anniversary edition. Seattle, WA: Hartley & Marks, 2012.
> [WorldCat record](https://search.worldcat.org/title/The-elements-of-typographic-style/oclc/808199932)

Verified 2026-12-17 against WorldCat (OCLC 808199932: edition, publisher,
place, year). The record shows no ISBN, so none is given. The measure figures
below were checked against Richard Rutter's
[webtypography.net §2.1.2](https://webtypography.net/2.1.2), which applies
the book to the web (CC BY-NC 4.0).

## Key ideas, in our words

- **Typography serves the text.** Its first duty is to let the reader read;
  a page that draws attention to its own design has failed.
- **Measure.** For a single column of serif text at reading size, roughly
  45 to 75 characters per line is comfortable, and about 66 is often called
  ideal. In multiple columns, around 40 to 50.
- **Leading follows the measure.** Longer lines need more space between them
  so the eye can find the next line; a darker or larger face also needs more.
- **Justified text needs hyphenation** and a good spacing engine; without
  them, word spaces stretch into gaps and rivers.
- **Proportion and margins.** Margins frame the text block and hold it on the
  page; they are part of the page, not wasted space.

## What it means for minima

- The measure is capped at about 66 characters on the default font and size,
  and never above 75 (bible §4.4). On wide screens the paginator adds a
  second column rather than stretching the line.
- Line spacing default stays at the spec's 1.65 for screen reading, inside
  the 1.2–2.2 bounds (spec §4.4).
- Justified is the default (owner decision 10), always with `hyphens: auto`
  and the publication's language set, so the engine can hyphenate. Ragged
  right is one switch away.
- Margins are a typographic setting, not chrome: they belong to the page
  profile.
