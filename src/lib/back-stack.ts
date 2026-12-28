/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Which layer Back and Escape close next (spec 5.1.5). Pure decisions: the caller performs the
 * closing, so ownership of focus and state stays at its call site.
 */

/** Which library-level layers are open, in topmost-first order. */
export interface LibraryLayers {
  confirmation: boolean;
  settings: boolean;
  exportSheet: boolean;
  metadataForm: boolean;
  bookActions: boolean;
  review: boolean;
  viewSheet: boolean;
  seriesFolder: boolean;
  syncPanel: boolean;
}

export type LibraryLayerId =
  | 'confirmation'
  | 'settings'
  | 'export'
  | 'metadata-form'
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
  // The check of a remote copy asks over Settings; Settings never opens over a question.
  if (open.confirmation) return 'confirmation';
  if (open.settings) return 'settings';
  if (open.exportSheet) return 'export';
  if (open.metadataForm) return 'metadata-form';
  if (open.bookActions) return 'book-actions';
  if (open.review) return 'review';
  if (open.viewSheet) return 'view-sheet';
  if (open.seriesFolder) return 'series-folder';
  if (open.syncPanel) return 'sync-panel';
  return null;
}

/** What the Settings page is showing when Back or Escape arrives. */
export interface SettingsBackState {
  /** A level is open over the one Settings was opened at. */
  nested: boolean;
  /** A confirmation dialog is open: Disconnect, or a cleanup of the cloud. */
  confirming: 'disconnect' | 'cleanup' | null;
  /** A connect, switch or disconnect is in flight. */
  transition: boolean;
  /** A Restore, or a cleanup of the cloud, is in flight. */
  restoring: boolean;
}

export type SettingsBack = 'close-confirmation' | 'hold' | 'up' | 'leave';

/**
 * The single step Back takes inside Settings. An open confirmation wins over a transition or a
 * pending Restore, so the user can always dismiss it; either in-flight mutation holds every
 * other step, and otherwise the levels close one at a time.
 */
export function settingsBack({ nested, confirming, transition, restoring }: SettingsBackState): SettingsBack {
  if (confirming !== null) return 'close-confirmation';
  if (transition || restoring) return 'hold';
  return nested ? 'up' : 'leave';
}
