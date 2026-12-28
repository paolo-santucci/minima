/* SPDX-License-Identifier: MPL-2.0 */
import { EXPORT_CATALOG } from '../../src/lib/export-strings';
import { CATALOG, SETTINGS_CATALOG } from '../../src/lib/strings';
import { SYNC_CATALOG } from '../../src/lib/sync/sync-strings';

/**
 * The accessible names and sentences the specs assert, read from the English catalogs the app renders from
 * (FR-33). A renamed label changes here once, and a spec that spells a sentence out by hand no longer drifts
 * from the application. The specs run on an English device unless they say
 * otherwise (`italian.spec.ts`), so only the `en` entries are exported.
 *
 * `SETTINGS` names the Settings page and its levels; `LIBRARY` names the library, the book-actions sheet, the
 * lifecycle confirmations and the review dialogs that the later suites drive.
 */
export const SETTINGS = SETTINGS_CATALOG.en;
export const LIBRARY = CATALOG.en;
export const EXPORT = EXPORT_CATALOG.en;

export const SYNC = SYNC_CATALOG.en;

/** Every section heading of the first Settings page, in order; synchronization is a row of its own. */
export const SETTINGS_SECTIONS = [EXPORT.section, SETTINGS.displaySection] as const;

/** The book-actions sheet: its name, the row labels and the named confirmations. */
export const BOOK_ACTIONS = {
  sheet: LIBRARY.bookActions,
  export: LIBRARY.bookMenuExport,
  edit: LIBRARY.bookMenuEdit,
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
