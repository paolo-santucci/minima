/* SPDX-License-Identifier: MPL-2.0 */
import { EXPORT_CATALOG } from '../../src/lib/export-strings';
import { CATALOG, SETTINGS_CATALOG } from '../../src/lib/strings';

/**
 * The accessible names and sentences the specs assert, read from the English catalogs the app renders from
 * (FR-33). A renamed label changes here once, and a spec that spells a sentence out by hand no longer drifts
 * from the application. The UI language is fixed to English, so only the `en` entries are exported.
 *
 * `SETTINGS` names the Settings page and its levels; `LIBRARY` names the library, the book-actions sheet, the
 * lifecycle confirmations and the review dialogs that the later suites drive.
 */
export const SETTINGS = SETTINGS_CATALOG.en;
export const LIBRARY = CATALOG.en;
export const EXPORT = EXPORT_CATALOG.en;

/** The two inert export sections after Obsidian, in the order the page draws them (bible 6.8). */
export const PLACEHOLDER_SECTIONS = [
  SETTINGS.placeholderBookMap,
  SETTINGS.placeholderQuoteExport,
] as const;

/** Every section heading of the Settings page, in order. */
export const SETTINGS_SECTIONS = [SETTINGS.syncSection, EXPORT.section, ...PLACEHOLDER_SECTIONS] as const;

/** The row that opens the Removed books level; its accessible name starts with the row title and may add a count. */
export const REMOVED_BOOKS_ROW = new RegExp('^' + SETTINGS.removedBooks);

/** The book-actions sheet: its name, the row labels and the named confirmations. */
export const BOOK_ACTIONS = {
  sheet: LIBRARY.bookActions,
  export: LIBRARY.bookMenuExport,
  finish: LIBRARY.bookMenuFinish,
  unfinish: LIBRARY.bookMenuUnfinish,
  clear: LIBRARY.bookMenuClear,
  evict: LIBRARY.bookMenuEvict,
  /** The whole text of the row: its label, then the hint that describes it. */
  evictText: LIBRARY.bookMenuEvict + LIBRARY.bookMenuEvictHint,
  remove: LIBRARY.bookMenuRemove,
  removeConfirm: LIBRARY.removeConfirm,
  clearConfirm: LIBRARY.clearConfirm,
  cancel: LIBRARY.cancel,
  removedSuccess: LIBRARY.removedSuccess,
  actionFailed: LIBRARY.actionFailed,
} as const;

/** The review dialogs: headings and the choices they offer. */
export const REVIEWS = {
  resumeHeading: LIBRARY.resumeHeading,
  resolveHighlightHeading: LIBRARY.resolveHighlightHeading,
  chooseVersionHeading: LIBRARY.chooseVersionHeading,
  useThisPosition: LIBRARY.useThisPosition,
  keepThisDevicePosition: LIBRARY.keepThisDevicePosition,
  startFromBeginning: LIBRARY.startFromBeginning,
  useThisVersion: LIBRARY.useThisVersion,
  cancel: LIBRARY.cancel,
} as const;

/** The lifecycle confirmations: titles and confirm verbs. */
export const LIFECYCLE = {
  downloadConfirm: LIBRARY.lifecycleDownloadConfirm,
  redownloadConfirm: LIBRARY.lifecycleRedownloadConfirm,
  evictConfirm: LIBRARY.lifecycleEvictConfirm,
  verifyConfirm: LIBRARY.lifecycleVerifyConfirm,
} as const;
