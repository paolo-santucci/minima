# Mobile platforms: Android and iOS

**Kind:** platform documentation, notes only · **Supports:** UX-013, immersive reading, back gesture, volume keys

> Android Developers. "Hide system bars for immersive mode".
> [developer.android.com/develop/ui/views/layout/immersive](https://developer.android.com/develop/ui/views/layout/immersive)
>
> Apple. *Human Interface Guidelines*.
> [developer.apple.com/design/human-interface-guidelines](https://developer.apple.com/design/human-interface-guidelines)

Verified 2026-12-17: the Android page exists at that address. API names below
are given for orientation and must be checked against the current SDK before
use.

## Key ideas, in our words

- **Immersive mode (Android).** An app can hide the status and navigation
  bars; the reader brings them back temporarily with a swipe from the edge.
  It is meant for reading, video and games. (`WindowInsetsControllerCompat`,
  `BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE`.)
- **Edge-to-edge and insets.** Content draws behind system bars; the app keeps
  interactive elements inside the safe insets and the gesture areas.
  On iOS the web view's scroll view must not apply the safe area as well
  (`contentInsetAdjustmentBehavior = .never`, `src-tauri/src/ios_viewport.rs`):
  otherwise the page is shorter than the screen by both insets and an empty
  strip shows below it.
  On Android the bars take explicit styles (`src-tauri/mobile/kotlin/SystemBars.kt`).
  The default of `enableEdgeToEdge()` follows the theme of the phone, not the
  appearance of the app, and lets the system draw a translucent band behind
  the navigation bar. The WebView can report no inset for the bars, so
  `ShellInsets.kt` sends them to the page as well.
- **A page that does not move.** Hiding the bars changes the insets, and a page
  laid out with them would repaginate at each tap. The book is laid out with
  `--reading-inset-*`, what stays covered while the bars are hidden: the display
  cutout on Android (`ShellInsets.kt`, which adds the bars in split screen,
  where the system keeps them). iOS reports only the present safe area, so the
  stylesheet reads a top inset up to 40 px as a status bar, which leaves, and a
  larger one as a cutout, which stays.
- **Back is the system's.** On Android the back gesture closes the topmost
  temporary thing (panel, controls) before leaving the book; it must never
  exit the book by surprise (spec §4.3, "Exit panel").
- **iOS.** The home indicator and status bar can be hidden in a full-screen
  reading context; the edge-swipe back gesture belongs to navigation and
  should not fight with page-turn swipes. The status bar is hidden through
  `src-tauri/src/status_bar.rs`. The home indicator stays: an auto-hidden one
  returns at every touch, so it would blink at each page turn.
- **Hardware keys.** Android delivers volume key events to the foreground
  app; using them for page turns is common in reading apps and must be
  opt-in or clearly a reading-mode behaviour, since they otherwise control
  volume.

## What it means for minima

- System bars hide while reading and return with the controls (owner
  decision 14). The status line stays above the bottom inset that is left while
  they are hidden.
- With the bars hidden, Android can take the first edge swipe to show them, so
  the back gesture may need a second one. Not tried on a physical device.
- Back: panel → controls → library, one step at a time.
- Volume keys turn pages on Android when the setting is on (default on in
  E-ink, off otherwise; owner decision 7). Up is back, down is forward.
- Page-turn swipes start away from the screen edges so they do not collide
  with system edge gestures.
