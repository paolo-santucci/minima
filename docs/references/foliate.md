# Foliate and foliate-js

**Kind:** Foliate app GPL-3.0 (notes only); foliate-js engine MIT (pinned dependency) · **Supports:** reading view, pagination, typography injection

> John Factotum. *Foliate*, a GTK ebook reader for GNOME.
> [github.com/johnfactotum/foliate](https://github.com/johnfactotum/foliate)
>
> John Factotum. *foliate-js*, a JavaScript library for rendering e-books in
> the browser. [github.com/johnfactotum/foliate-js](https://github.com/johnfactotum/foliate-js)

Verified 2026-12-17: Foliate's `COPYING` is GPL-3.0; foliate-js's `LICENSE`
is MIT (Copyright 2022 John Factotum). minima pins foliate-js by revision and
digest; see `docs/development.md` and
`docs/evidence/reports/foliate-source.md`. The notes on Foliate's chrome
describe the GNOME app as commonly shipped and were not re-checked on a
running build for this page.

## Key ideas, in our words

- **Same engine, native shell.** Foliate (GNOME) is built on foliate-js, the
  engine minima embeds, so it shows what the engine can do in a polished
  reading app: paginated and scrolled layouts, column count by width, injected
  typography, themes, annotations.
- **Quiet chrome.** Foliate hides its header bar while reading and brings it
  back on pointer movement or tap, with a progress slider and location in the
  footer.
- **The engine owns layout.** Pagination, columns, page gaps and margins are
  paginator attributes; fonts, line height and justification are CSS injected
  into the book's documents.

## What it means for minima

- Use Foliate to check expectations for the Linux build: what a GNOME user
  thinks a reader should do with the keyboard and pointer.
- Typography tokens (bible §4.3) are applied through foliate-js's styles and
  paginator attributes, never by editing book files.
- Two columns on wide screens come from the paginator's maximum column count,
  driven by the measure rule (bible §4.4), not a separate layout.
- Do not copy Foliate's GPL code or strings. foliate-js (MIT) is used as the
  pinned dependency only.
