/* SPDX-License-Identifier: MPL-2.0 */
/**
 * The Android status and navigation bars lie over the page, so the colour of their icons has to
 * follow the appearance of the app, which can differ from the theme of the phone. Only the page
 * knows it: it tells the shell's `SystemBars.kt`. The page also says when it wants the bars out of
 * the way, on Android and on iOS (bible §2).
 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import { themeOf, type AppearanceName } from './appearance';

/** The contract with `src-tauri/mobile/kotlin/SystemBars.kt`. */
const BRIDGE = 'MinimaSystemBars';
interface Bridge { darkPage(dark: boolean): void; hide(hidden: boolean): void }

/** Does nothing where the shell has no such bars: Linux, iOS and the browser preview. */
export function matchSystemBars(target: object, appearance: AppearanceName): void {
  const bridge = (target as { [BRIDGE]?: Bridge })[BRIDGE];
  // Called on the bridge: an Android interface method refuses any other receiver.
  bridge?.darkPage(themeOf(appearance) === 'night');
}

/**
 * Hides the system bars, or brings them back. Android has the bridge; elsewhere the native command
 * hides the iOS status bar and does nothing on Linux. A refusal is dropped on purpose: a bar that
 * stays covers no text the reader needs, and nothing waits for the answer.
 */
export function hideSystemBars(target: object, hidden: boolean): void {
  const bridge = (target as { [BRIDGE]?: Bridge })[BRIDGE];
  if (bridge) { bridge.hide(hidden); return; }
  if (isTauri()) invoke('set_status_bar_hidden', { hidden }).catch(() => {});
}
