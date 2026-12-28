# E-ink displays

**Kind:** vendor and SDK documentation, notes only · **Supports:** E-ink appearance (bible §8), motion (§7), owner decisions 5–7 of 2026-12-17

> Onyx BOOX SDK, "EPD Rendering", unofficial documentation of the
> onyx-inking SDK. [progressive-kiwi.github.io/onyx-inking-unofficial-docs/epd-rendering.html](https://progressive-kiwi.github.io/onyx-inking-unofficial-docs/epd-rendering.html)
>
> Readwise, "Using Reader on e-ink devices".
> [docs.readwise.io/reader/docs/faqs/eink](https://docs.readwise.io/reader/docs/faqs/eink)

Verified 2026-12-17 against both pages. Timings are the vendor's approximate
figures for its panels and vary by device. Nothing here has yet been tested on
the owner's device (a Bigme with a Kaleido colour panel); see "To verify".

## Key ideas, in our words

- **The panel is slow and remembers.** Electrophoretic pixels are moved by
  voltage sequences called *waveforms*. A full greyscale clear flashes the
  screen black and takes the better part of a second; fast modes skip the
  flash but leave faint traces of the previous image (*ghosting*).
- **Typical modes:** a full clear (GC, about 700 ms, flashes, removes ghosts);
  a high-quality default that keeps greys (about 300 ms); a direct update to
  black or white only (DU, about 120 ms); and a two-level fast mode (A2, about
  20–30 ms, no greys, ghosts build up). The app does not choose among them
  from a WebView; the device firmware does, often per app.
- **Greys are expensive.** Mid-greys, gradients, anti-aliased edges and
  semi-transparent layers need the slow greyscale modes and are the first to
  ghost or dither in fast modes. Pure black on white survives every mode.
- **Motion is the enemy.** Every animation frame is a refresh. Fades, slides
  and smooth scrolling produce smears and lag; an instant change is both
  faster and cleaner.
- **Full refresh on page turns, partial for small changes.** Vendors advise
  clearing ghosts on big content changes such as a page turn, and fast
  partial updates for small, local ones.
- **Readers expect hardware keys.** E-ink apps commonly let the volume keys
  (Android) turn pages, and turn on an e-ink mode by themselves when they
  detect such a device.
- **Colour panels are muted.** Kaleido colour filters lower resolution and
  saturation for colour content; text stays black and white at full
  resolution. A monochrome interface is the safe default (owner decision).

## What it means for minima

- E-ink mode (bible §8) uses only `#000` and `#fff` (Night swaps them), no opacity, no
  shadows, no gradients, no rounded anti-aliased corners in the chrome.
- No animation or transition of any kind; controls appear and disappear in one
  frame; page turns are instant; scrolling layout is unavailable.
- Pressed states are an instant inversion, so the reader gets feedback even
  while the panel lags.
- Highlights are an underline, not a tint (owner decision 15).
- Selected text is inverted, and nothing else is redrawn while it is dragged. On
  the owner's Bigme (2026-12-28, build 41) the system's selection seemed not to
  move, then took a whole page at once.
- E-ink is a mode the reader turns on in Settings, on any device. minima does
  not detect e-ink screens (owner decision, 2026-12-28): Android has no API for
  it, and a list of models would always be out of date.

## To verify on a device

- How the Bigme firmware's per-app refresh modes treat the Tauri WebView, and
  which mode gives the cleanest page turn.
- Whether an instant full-page repaint triggers a clean refresh or ghosts.
- How much the inverted Night theme ghosts.
- Volume key events reaching the app while the WebView has focus.
