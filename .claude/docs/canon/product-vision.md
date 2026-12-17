# Product vision: minima

> **Status:** Approved on 2026-12-17
> **Last updated:** 2026-12-17
> **In one sentence:** minima is a local-first ebook reader for people who want the book to have the page to itself.

## Audience and problem

- **Who:** The focused reader, who wants the text and nothing competing with it, mainly on a phone or tablet, with Linux as a complement. When readers' needs disagree, this reader wins.
- **Problem:** Reading apps surround the book with clutter and upselling, and keep books and highlights tied to one vendor.
- **Today they:** Use store apps such as Kindle, Apple Books or Play Books, and put up with the clutter and lock-in.

## North star

**NS.** When you open a book, nothing competes with the text until you ask for something.

The permanent reading view holds the book and the time left in the chapter. Everything else is called up when wanted and then goes away. This rules out anything that asks for attention on its own.

## User promises

- **P1. Clean page.** The reading view shows only the text and the time left in the chapter. *You can tell it holds when:* after controls are dismissed, nothing else stays on screen, apart from system interface or a necessary error or accessibility notice.
- **P2. Works offline.** Reading, your position and your highlights never need a network, a login or sync. *You can tell it holds when:* in airplane mode you can open a book on the device, resume and highlight.
- **P3. Nothing lost.** No sync, retry, export or update silently discards a note, a highlight or your place. *You can tell it holds when:* after a conflict or an interrupted operation, every version is still there or you were asked.
- **P4. No watching.** No minima account, no telemetry, no ads; your library syncs only to storage you chose. *You can tell it holds when:* network traffic shows no destination you did not choose.
- **P5. Sync you can see.** The toolbar shows whether your position, notes and highlights are synced, so you can check when you want to, for example before going offline. *You can tell it holds when:* after a change made offline, the status shows it as not yet synced, and it shows synced only once the sync has succeeded.

## Strategic bets

- **B1. Less is the feature.** We believe focused readers prefer a nearly empty page to options. So we invest in reading with almost nothing on screen. We give up readers who want control. We would be wrong if the founder or other users keep needing visible buttons or settings to read comfortably.
- **B2. Your own files.** We believe enough readers have DRM-free EPUB files. So we invest in reading those well. We give up most store-bought books. No test of this bet is agreed yet.
- **B3. Your own storage.** We believe readers will set up their own Dropbox or WebDAV. So we invest in sync with no minima server. We give up easy setup, and sync for readers who will not do it. No test of this bet is agreed yet.

## Non-goals

- **NG1. No stats or streaks.** We will not add reading goals, streaks, badges or dashboards, even though they are a common way to bring people back.
- **NG2. No store or social layer.** We will not sell books or add discovery feeds, sharing or reviews, even though readers may want to find the next book where they read.
- **NG3. No deep customizing.** We will not add layout editors, gesture mapping or power-user settings, even though some readers will ask for more control.

## Decision principles

- **D1. Safety over silence.** When keeping the page clean conflicts with not losing information, choose not losing information, because a warning can be dismissed and a lost note may be gone for good.
- **D2. Page over features.** When a feature would add something permanent to the reading view, choose the clean page, because the empty page is the point of minima.
- **D3. Complete over soon.** When shipping early conflicts with delivering the planned product on iOS, Android and Linux, choose completeness, because minima is built to be done well, not to meet a date.

### Priority order

1. D1: protecting the reader's own words and place comes before how the page looks.
2. D2: completeness never justifies clutter on the reading page.
3. D3: applies once nothing is at risk and the page stays clean.

## Positioning and story

- **Positioning:** For readers who want only the book, minima is a local-first ebook reader that gives the page to the text. Unlike store reading apps, it shows nothing but the book.
- **Why this exists:** It is mainly a personal craft project: something the founder wants to build well for their own use. Wide adoption is a bonus.
- **What sets it apart:** A reading page with only the text and the time left in the chapter.

## Success signals

- **S1.** The founder reads all their DRM-free books in minima, on every device, and does not go back to another app (supports NS / B1). No target yet.
- **S2.** Months of use pass with no lost highlight, note or reading position (supports P3). No target yet.

## Open questions

- Will other formats (PDF, comics, audiobooks) come later? *Why it matters:* they are neither planned nor ruled out. *Who can answer:* founder.
- What would show that B2 or B3 is wrong? *Why it matters:* a bet with no test cannot be revisited on evidence. *Who can answer:* founder.
