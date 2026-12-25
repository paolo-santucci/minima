/* SPDX-License-Identifier: MPL-2.0 */
import type { LibraryBook } from './library-view';
import type { LibraryEntry } from './model';

/** Calibre writes year 0101 for "no publication date". */
const NO_DATE_YEAR = '0101';

/** The declared publication date, or null when there is none. */
export function declaredDate(published: string | null): string | null {
  return published?.startsWith(NO_DATE_YEAR) ? null : published;
}

/**
 * What a book is arranged by: a book on this device, or one known only from the journal,
 * whose value may lack any of the enrichment.
 */
export type ArrangeableBook = Pick<LibraryEntry, 'id' | 'title' | 'author'> &
  Partial<Pick<LibraryEntry, 'titleSort' | 'authors' | 'published' | 'series' | 'seriesIndex'>>;

/** The arrangement input for one book. Pure; the same function serves both runtimes. */
export function toLibraryBook(source: ArrangeableBook): LibraryBook {
  const { id, title, author, titleSort, authors, published = null, series = null, seriesIndex = null } = source;
  const plainAuthors = author.trim() ? [{ name: author, sort: author }] : [];
  return {
    id,
    title,
    titleSort: titleSort ?? title,
    authors: authors?.length ? authors : plainAuthors,
    published: declaredDate(published),
    series,
    seriesIndex,
  };
}
