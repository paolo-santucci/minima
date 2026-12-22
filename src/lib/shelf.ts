/* SPDX-License-Identifier: MPL-2.0 */
/**
 * The one shelf (spec section 4.3): books on this device and books known only from the journal,
 * merged into one entry per book. Pure: it reads nothing and knows nothing of Svelte, storage or
 * the provider.
 */
import { toLibraryBook } from './library-entry';
import type { LibraryBook } from './library-view';
import type { LibraryEntry } from './model';
import type { BookValue } from './sync/journal';

/** The SHA-256 of a book. */
export type ShelfKey = string;

export type ShelfEntry =
  | { origin: 'local'; key: ShelfKey; bookId: string; book: LibraryBook; entry: LibraryEntry }
  | { origin: 'journal'; key: ShelfKey; bookId: string; book: LibraryBook };

export interface ShelfInput {
  local: LibraryEntry[];
  journal: { live: Map<string, BookValue>; conflicted: Set<string>; removed: Set<string> };
}

/**
 * Merges the inputs by the decision table of spec section 4.3. A book present on this device is
 * always shown: it wins over the journal, even over a removal, so that a re-import is visible
 * before it is captured. A removed or conflicted book that is not held has no card.
 */
export function buildShelf({ local, journal }: ShelfInput): ShelfEntry[] {
  const { live, conflicted, removed } = journal;
  const localIds = new Set(local.map(entry => entry.id));

  const localEntries = local.map((entry): ShelfEntry =>
    ({ origin: 'local', key: entry.id, bookId: entry.id, book: toLibraryBook(entry), entry }));

  const journalEntries = [...live]
    .filter(([bookId]) => !localIds.has(bookId) && !removed.has(bookId) && !conflicted.has(bookId))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([bookId, value]): ShelfEntry =>
      ({ origin: 'journal', key: bookId, bookId, book: toLibraryBook({ ...value, id: bookId }) }));

  return [...localEntries, ...journalEntries];
}
