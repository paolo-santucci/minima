# Reading fonts: Literata and Atkinson Hyperlegible

**Kind:** fonts under the SIL Open Font License 1.1, notes · **Supports:** bible §4.3, owner decision 9

> TypeTogether (Veronika Burian, José Scaglione and team). *Literata*.
> Commissioned by Google for Google Play Books; expanded and released free in
> 2019. [type-together.com/literata](https://type-together.com/Literata) ·
> [Google Fonts](https://fonts.google.com/specimen/Literata/about)
>
> Braille Institute of America, with Applied Design Works. *Atkinson
> Hyperlegible*. [Google Fonts](https://fonts.google.com/specimen/Atkinson+Hyperlegible/about) ·
> [Source](https://github.com/googlefonts/atkinson-hyperlegible)

Verified 2026-12-17 against the Google Fonts and TypeTogether pages and the
source repository. Confirm each font's `OFL.txt` again when bundling, and
whether to use *Atkinson Hyperlegible Next* (2025) instead.

## Key ideas, in our words

- **Literata** was designed for long reading on screens, as the house face of
  an ebook store: sturdy serifs, open shapes, generous x-height, variable
  weight and optical size. It is packaged in Fedora, minima's reference
  environment.
- **Atkinson Hyperlegible** was designed for readers with low vision: letters
  that are easily confused (I l 1, 0 O, b d p q) are made distinct.
- Both are under the SIL Open Font License, which allows bundling in an
  MPL-2.0 app as long as the fonts keep their licence and are not sold alone.

## What it means for minima

- Three font choices: **Serif** (Literata, default), **Sans** (Atkinson
  Hyperlegible) and **Original** (the publisher's fonts, as the book defines
  them).
- Bundle the fonts with the app and ship each `OFL.txt` next to the font
  files; do not load fonts from the network (P2, P4). *Done:* the faces come
  from the pinned Fontsource packages (`@fontsource/literata`,
  `@fontsource/atkinson-hyperlegible-next`), whose `LICENSE` files are the OFL
  1.1 text with the copyright lines. They are copied unedited to
  `public/licenses/`, which Vite copies to `licenses/` in the build, and a unit
  test checks they stay identical to the installed packages' files.
- Georgia is not bundled; it stays only as a system fallback.
