/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Which layer Back and Escape close next (spec 5.1.5). Pure decisions: the caller performs the
 * closing, so ownership of focus and state stays at its call site.
 */

/** Which library-level layers are open, in topmost-first order. */
export interface LibraryLayers {
  settings: boolean;
  exportSheet: boolean;
  confirmation: boolean;
  bookActions: boolean;
  review: boolean;
  viewSheet: boolean;
  seriesFolder: boolean;
  syncPanel: boolean;
}

export type LibraryLayerId =
  | 'settings'
  | 'export'
  | 'confirmation'
  | 'book-actions'
  | 'review'
  | 'view-sheet'
  | 'series-folder'
  | 'sync-panel';

/**
 * The topmost open layer, or null when none is open.
 *
 * The order is stacking by design (a modal sits above what it was opened from), never the
 * order the layers have in the markup: layers are mounted in an unrelated order, and the
 * cloud panel stays mounted while closed. Callers therefore switch on this explicit id
 * instead of querying open dialogs in the DOM. The decision reads only the booleans passed
 * in, so it is pure and repeatable even for a frozen snapshot.
 */
export function topLibraryLayer(open: LibraryLayers): LibraryLayerId | null {
  if (open.settings) return 'settings';
  if (open.exportSheet) return 'export';
  if (open.confirmation) return 'confirmation';
  if (open.bookActions) return 'book-actions';
  if (open.review) return 'review';
  if (open.viewSheet) return 'view-sheet';
  if (open.seriesFolder) return 'series-folder';
  if (open.syncPanel) return 'sync-panel';
  return null;
}

/** What the Settings page is showing when Back or Escape arrives. */
export interface SettingsBackState {
  level: 'page' | 'sync-setup' | 'removed-books' | 'cloud-content' | 'export';
  /** A confirmation dialog is open: Disconnect, or a cleanup of the cloud. */
  confirming: 'disconnect' | 'cleanup' | null;
  /** A connect, switch or disconnect is in flight. */
  transition: boolean;
  /** A Restore, or a cleanup of the cloud, is in flight. */
  restoring: boolean;
}

export type SettingsBack = 'close-confirmation' | 'hold' | 'sync-setup' | 'removed-books' | 'cloud-content' | 'export' | 'leave';

/**
 * The single step Back takes inside Settings. An open confirmation wins over a transition or a
 * pending Restore, so the user can always dismiss it; either in-flight mutation holds every
 * other step, and otherwise the current level closes one at a time.
 */
export function settingsBack({ level, confirming, transition, restoring }: SettingsBackState): SettingsBack {
  if (confirming !== null) return 'close-confirmation';
  if (transition || restoring) return 'hold';
  return level === 'page' ? 'leave' : level;
}
