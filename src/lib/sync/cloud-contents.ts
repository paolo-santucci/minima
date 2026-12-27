/* SPDX-License-Identifier: MPL-2.0 */
/** The books of the sync folder by title (LIB-018), from the journal already read: the folder is never listed. */
import type { RemoteCatalogEntry } from './remote-catalog';
import type { RemovedBookRow } from './removed-books';

export interface CloudBook { bookId: string; title: string; author: string; onDevice: boolean }
export interface CloudRemovedBook { row: RemovedBookRow; /** Its files are gone from the folder. */ deleted: boolean }
export interface CloudContents { books: CloudBook[]; removed: CloudRemovedBook[] }

const collator = new Intl.Collator(undefined, { sensitivity: 'base' });

export function cloudContents(input: {
  entries: readonly RemoteCatalogEntry[];
  held: ReadonlySet<string>;
  removed: readonly RemovedBookRow[];
  purged: ReadonlySet<string>;
}): CloudContents {
  const books = input.entries.flatMap(({ bookId, versions }): CloudBook[] => {
    const metadata = versions.find(version => version.metadata !== null)?.metadata;
    if (!metadata) return [];
    return [{ bookId, title: metadata.title.trim() || metadata.filename, author: metadata.author, onDevice: input.held.has(bookId) }];
  });
  return {
    books: books.sort((a, b) => collator.compare(a.title, b.title) || a.bookId.localeCompare(b.bookId)),
    removed: input.removed.map(row => ({ row, deleted: input.purged.has(row.bookId) })),
  };
}
