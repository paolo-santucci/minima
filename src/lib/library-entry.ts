/* SPDX-License-Identifier: MPL-2.0 */
import type { LibraryBook } from './library-view';
import type { LibraryEntry } from './model';

/** Calibre writes year 0101 for "no publication date". */
const NO_DATE_YEAR = '0101';

/** The arrangement input for one listed book. Pure; the same function serves both runtimes. */
export function toLibraryBook(entry: LibraryEntry): LibraryBook {
  const { id, title, author, titleSort, authors, published, series, seriesIndex } = entry;
  const plainAuthors = author.trim() ? [{ name: author, sort: author }] : [];
  return {
    id,
    title,
    titleSort: titleSort ?? title,
    authors: authors?.length ? authors : plainAuthors,
    published: published?.startsWith(NO_DATE_YEAR) ? null : published,
    series,
    seriesIndex,
  };
}
