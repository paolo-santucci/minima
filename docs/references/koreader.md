# KOReader

**Kind:** open-source app under AGPL-3.0, notes only · **Supports:** e-ink appearance (bible §8), page-turn keys, refresh

> KOReader contributors. *KOReader: an ebook reader application for e-ink
> devices*. [github.com/koreader/koreader](https://github.com/koreader/koreader).

Verified 2026-12-17: the repository's `COPYING` file is the GNU Affero General
Public License v3. Setting names below are given in general terms because they
were not checked against a current build; check them on a device before
quoting them.

## Key ideas, in our words

- **Built for e-ink first.** KOReader runs on Kobo, Kindle, PocketBook and
  Android e-ink devices and drives the panel directly where it can. Its
  interface avoids animation and grey fills, and uses high-contrast lines and
  inverted (black) pressed states for feedback.
- **Refresh is the reader's choice.** It lets the reader decide how often a
  page turn does a full, flashing refresh to clear ghosting, versus faster
  partial refreshes.
- **Physical keys turn pages.** Hardware page buttons and, on Android, the
  volume keys turn pages.
- **Many settings, deep menus.** KOReader exposes almost everything. That is
  the opposite of minima's bet B1 and non-goal NG3: we study its e-ink
  behaviour, not its menus.

## What it means for minima

- Pressed state on e-ink is an instant inversion, not a fade (bible §8.3).
- Volume keys turn pages on Android; on by default in the E-ink appearance
  (owner decision, 2026-12-17).
- Full-refresh control needs vendor APIs a WebView does not have. It stays an
  open point (bible §10), not an MVP promise.
- License: AGPL-3.0 is incompatible with copying into an MPL-2.0 app. Read it,
  never copy code, strings or icons.
