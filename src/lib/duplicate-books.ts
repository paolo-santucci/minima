// SPDX-License-Identifier: MPL-2.0
/**
 * Finds the copies of one book on the shelf. A book is identified by the SHA-256 of its file, so
 * the same book saved twice, for example with an edited cover or other metadata, is two books.
 * Title and authors are all that is known of a book that is not on this device, so they decide
 * what is offered as a copy; the reader decides whether it is one. Pure.
 */
import { fold, type LibraryBook } from './library-view';

/** The words of a text in a fixed order, so `Austen, Jane` and `Jane Austen` are one name. */
const nameWords = (name: string): string => words(name).sort().join(' ');
const words = (text: string): string[] => fold(text).match(/[\p{L}\p{N}]+/gu) ?? [];

function identity({ title, authors }: LibraryBook): string | null {
  const titleWords = words(title).join(' ');
  return titleWords === '' ? null : titleWords + '\n' + authors.map(({ name }) => nameWords(name)).sort().join('\n');
}

/** Volumes of one work may share the title and differ in their place in the series. */
const differentVolumes = (a: LibraryBook, b: LibraryBook): boolean =>
  a.seriesIndex !== null && b.seriesIndex !== null && a.seriesIndex !== b.seriesIndex;

/** The other books of the shelf that look like copies of `book`, in shelf order. */
export function copiesOf(book: LibraryBook, shelf: readonly LibraryBook[]): LibraryBook[] {
  const sought = identity(book);
  if (sought === null) return [];
  return shelf.filter(other => other.id !== book.id && identity(other) === sought && !differentVolumes(book, other));
}
