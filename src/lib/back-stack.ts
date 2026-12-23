/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Which layer Back and Escape close next (spec 4.4). Pure decisions: the caller performs the
 * closing, so ownership of focus and state stays at its call site.
 */

/** Which library-level layers are open. */
export interface LibraryLayers {
  settings: boolean;
  clearConfirmation: boolean;
  viewSheet: boolean;
  inner: boolean;
  seriesFolder: boolean;
  syncPanel: boolean;
}

export type LibraryLayerId = 'settings' | 'clear-confirmation' | 'view-sheet' | 'inner' | 'series-folder' | 'sync-panel';

/**
 * The topmost open layer, or null when none is open.
 *
 * The order is stacking by design (a modal sits above what it was opened from), not DOM order:
 * layers are mounted in an order unrelated to which one the user sees on top, and the cloud
 * panel stays mounted while closed.
 */
export function topLibraryLayer(open: LibraryLayers): LibraryLayerId | null {
  if (open.settings) return 'settings';
  if (open.clearConfirmation) return 'clear-confirmation';
  if (open.viewSheet) return 'view-sheet';
  if (open.inner) return 'inner';
  if (open.seriesFolder) return 'series-folder';
  if (open.syncPanel) return 'sync-panel';
  return null;
}

/** What the Settings page is showing when Back or Escape arrives. */
export interface SettingsBackState {
  level: 'page' | 'sync-setup';
  /** The Disconnect confirmation dialog is open. */
  confirming: boolean;
  /** A connect, switch or disconnect is in flight. */
  transition: boolean;
}

export type SettingsBack = 'close-confirmation' | 'hold' | 'sync-setup' | 'leave';

/**
 * The single step Back takes inside Settings. An open confirmation wins over a transition, so
 * the user can always dismiss it; a transition holds everything else shut.
 */
export function settingsBack({ level, confirming, transition }: SettingsBackState): SettingsBack {
  if (confirming) return 'close-confirmation';
  if (transition) return 'hold';
  if (level === 'sync-setup') return 'sync-setup';
  return 'leave';
}
