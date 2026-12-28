/* SPDX-License-Identifier: MPL-2.0 */
/**
 * The Android status and navigation bars lie over the page, so the colour of their icons has to
 * follow the appearance of the app, which can differ from the theme of the phone. Only the page
 * knows it: it tells the shell's `SystemBars.kt`.
 */
import { themeOf, type AppearanceName } from './appearance';

/** The contract with `src-tauri/mobile/kotlin/SystemBars.kt`. */
const BRIDGE = 'MinimaSystemBars';

/** Does nothing where the shell has no such bars: Linux, iOS and the browser preview. */
export function matchSystemBars(target: object, appearance: AppearanceName): void {
  const bridge = (target as { [BRIDGE]?: { darkPage(dark: boolean): void } })[BRIDGE];
  // Called on the bridge: an Android interface method refuses any other receiver.
  bridge?.darkPage(themeOf(appearance) === 'night');
}
