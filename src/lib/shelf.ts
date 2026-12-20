/* SPDX-License-Identifier: MPL-2.0 */
/**
 * The one shelf (spec section 4.3): books on this device, books known only from the journal
 * and files found in the sync folder, merged into one entry per book or file. Pure: it reads
 * nothing and knows nothing of Svelte, storage or the provider. Source paths are compared
 * natively; rows are only identified here by the exact keys native code answered with.
 */
import { toLibraryBook } from './library-entry';
import type { LibraryBook } from './library-view';
import type { LibraryEntry } from './model';
import type { BookValue } from './sync/journal';
import type { RemoteFileKey, ShelfRow, SourceMatch } from './sync/remote-library';

/** The SHA-256 of a book; `file:<revision>:<path>` for a found file, which has no book id. */
export type ShelfKey = string;

export type ShelfEntry =
  | { origin: 'local'; key: ShelfKey; bookId: string; book: LibraryBook; entry: LibraryEntry }
  | { origin: 'journal'; key: ShelfKey; bookId: string; book: LibraryBook; rows: RemoteFileKey[]; thumbnail?: RemoteFileKey }
  | {
      origin: 'found';
      key: ShelfKey;
      file: RemoteFileKey & { size: number };
      book: LibraryBook;
      fileName: string;
      unsupported: boolean;
      thumbnail?: RemoteFileKey;
    };

export interface ShelfInput {
  local: LibraryEntry[];
  /** `removed` carries the sources of the values the tombstones superseded. */
  journal: { live: Map<string, BookValue>; conflicted: Set<string>; removed: Map<string, RemoteFileKey[]> };
  found: { scope: 'current' | 'not-current'; rows: ShelfRow[] };
  matches: SourceMatch[];
}

const rowId = ({ path, revision }: RemoteFileKey) => path + '\0' + revision;
const keyOf = ({ path, revision }: RemoteFileKey): RemoteFileKey => ({ path, revision });

function foundEntry(row: ShelfRow): ShelfEntry {
  const key = `file:${row.revision}:${row.path}`;
  const fileName = row.path.slice(row.path.lastIndexOf('/') + 1);
  const unsupported = row.status === 'unsupported';
  const { metadata } = row;
  const recorded = metadata?.title.trim();
  // An unsupported file is named as it is; a readable one without a title drops the extension.
  const title = recorded || (unsupported ? fileName : fileName.replace(/\.epub$/i, ''));
  const book = toLibraryBook({
    ...metadata,
    id: key,
    title,
    author: metadata?.author ?? '',
    titleSort: (recorded && metadata?.titleSort.trim()) || title,
  });
  return {
    origin: 'found',
    key,
    file: { ...keyOf(row), size: row.size },
    book,
    fileName,
    unsupported,
    ...(row.thumbnail ? { thumbnail: keyOf(row) } : {}),
  };
}

/**
 * Merges the inputs by the decision table of spec section 4.3. A book present on this device is
 * always shown: it wins over the journal, even over a removal, so that a re-import is visible
 * before it is captured. A removed or conflicted book that is not held has no card.
 * A found file is absorbed by any book it is matched or linked to.
 */
export function buildShelf({ local, journal, found, matches }: ShelfInput): ShelfEntry[] {
  const { live, conflicted, removed } = journal;
  const rows = found.scope === 'current' ? found.rows : [];
  const localIds = new Set(local.map(entry => entry.id));
  const books = new Set([...localIds, ...live.keys(), ...conflicted, ...removed.keys()]);
  const matchedRows = new Set(matches.flatMap(match => match.rows.map(rowId)));
  const rowsByBook = new Map(matches.map(match => [match.bookId, match.rows]));
  const covers = new Set(rows.filter(row => row.thumbnail).map(rowId));

  const localEntries = local.map((entry): ShelfEntry =>
    ({ origin: 'local', key: entry.id, bookId: entry.id, book: toLibraryBook(entry), entry }));

  const journalEntries = [...live]
    .filter(([bookId]) => !localIds.has(bookId) && !removed.has(bookId) && !conflicted.has(bookId))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([bookId, value]): ShelfEntry => {
      const matched = rowsByBook.get(bookId) ?? [];
      const thumbnail = matched.find(row => covers.has(rowId(row)));
      return {
        origin: 'journal',
        key: bookId,
        bookId,
        book: toLibraryBook({ ...value, id: bookId }),
        rows: matched,
        ...(thumbnail ? { thumbnail } : {}),
      };
    });

  const foundEntries = rows
    .filter(row => row.status === 'ready' || row.status === 'unsupported')
    .filter(row => !matchedRows.has(rowId(row)) && !(row.fingerprint && books.has(row.fingerprint)))
    // A file downloaded once and found to be a removed or held book is not offered again. Other
    // downloads stay: a journal book's card would not have this unlinked file to fetch.
    .filter(row => !(row.downloaded && (removed.has(row.downloaded) || localIds.has(row.downloaded))))
    .map(foundEntry);

  return [...localEntries, ...journalEntries, ...foundEntries];
}
