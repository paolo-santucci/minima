/* SPDX-License-Identifier: MPL-2.0 */
/**
 * The library grouping and sort choices (FR-20, FR-21). The preference is
 * device-local, never synchronized and not part of the native settings.
 */
import { DEFAULT_LIBRARY_VIEW, type GroupBy, type LibraryView, type SortBy } from './library-view';

export const LIBRARY_VIEW_KEY = 'minima.library-view.v1';

const GROUPINGS: readonly GroupBy[] = ['author', 'year', 'title'];
const SORTS: readonly SortBy[] = ['published', 'author', 'title'];

/** Per field: a known value is kept, anything else takes its DEFAULT_LIBRARY_VIEW value. */
export function normalizeLibraryView(value: unknown): LibraryView {
  const v = value && typeof value === 'object' ? value as Partial<LibraryView> : {};
  return {
    groupBy: GROUPINGS.find(known => known === v.groupBy) ?? DEFAULT_LIBRARY_VIEW.groupBy,
    sortBy: SORTS.find(known => known === v.sortBy) ?? DEFAULT_LIBRARY_VIEW.sortBy,
    descending: typeof v.descending === 'boolean' ? v.descending : DEFAULT_LIBRARY_VIEW.descending,
  };
}

/** Never throws: unreadable storage or invalid JSON gives the default (FR-21). */
export function loadLibraryView(): LibraryView {
  try { return normalizeLibraryView(JSON.parse(localStorage.getItem(LIBRARY_VIEW_KEY) ?? 'null')); }
  catch { return { ...DEFAULT_LIBRARY_VIEW }; }
}

/** Writes the normalised value; throws what localStorage throws (quota, disabled). */
export function saveLibraryView(view: LibraryView): void {
  localStorage.setItem(LIBRARY_VIEW_KEY, JSON.stringify(normalizeLibraryView(view)));
}
