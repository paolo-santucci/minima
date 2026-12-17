# Readwise Reader

**Kind:** proprietary app, notes only · **Role:** the owner's reference app (chosen 2026-12-17) · **Supports:** NS, P1, appearance panel, e-ink mode

> Readwise Reader, by Readwise Inc. Web, iOS and Android.
> [Product page](https://readwise.io/read) ·
> [Documentation](https://docs.readwise.io/) ·
> [Using Reader on e-ink devices](https://docs.readwise.io/reader/docs/faqs/eink) ·
> [How to optimize for long-form reading](https://docs.readwise.io/reader/guides/workflows/longform-reading)

Verified 2026-12-17 against the two documentation pages above. A third-party
design analysis was also read
([Blake Crosley, "Readwise Reader"](https://blakecrosley.com/guides/design/readwise-reader));
claims taken only from it are marked *(third party)*.

## Key ideas, in our words

- **The surface disappears.** In the reading view the chrome hides and only
  text and margins remain; controls come back on request and leave again
  *(third party)*.
- **A long-form view for books.** For EPUBs Reader switches to a layout that
  hides the action-heavy bottom bar and keeps only reading progress and the
  appearance menu, which moves to a corner. It is on by default for EPUBs.
- **Paged by default for books.** EPUBs open in "paged scroll" (book-like page
  turns); continuous scroll is the alternative, per document.
- **Justify is a choice.** Justified text is a toggle under the further
  ("More") style settings, so the first level of the appearance menu stays
  short.
- **E-ink Mode is one switch over four settings:** reduce motion, reduce page
  animations, high-contrast interface, and volume buttons turn pages (Android
  only). It turns on by itself when Reader detects an e-ink device; each
  setting can also be set on its own.
- **One reading system for all content.** Typography, highlights and
  shortcuts are the same everywhere *(third party)*.
- **Muted highlight colours** and notes kept out of the text column
  *(third party)*.

## What it means for minima

- Same stance as the north star: the page belongs to the text and the
  controls are temporary (NS, P1). We go further: our permanent view also
  keeps the time left in the chapter, nothing else.
- The appearance panel follows Reader's two levels: frequent choices first,
  justification, spacing and layout under "More" (bible §6.5,
  [progressive disclosure](nielsen-progressive-disclosure.md)).
- Paged by default, scroll as an option, as Reader does for books.
- minima's E-ink appearance borrows Reader's bundle (no motion, high-contrast
  chrome, volume keys) and adds what Reader does not document: pure black on
  white, no greys or transparency, pages only (bible §8).
- Unlike Reader we offer **one** highlight style, not a palette: fewer choices
  while reading ([Hick](hicks-law.md)), and it survives e-ink.
- Do not copy Reader's strings, icons or layout literally; it is a reference,
  not a template.
