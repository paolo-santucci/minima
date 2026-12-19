/* SPDX-License-Identifier: MPL-2.0 */

/**
 * English and Italian entries for the strings the library UI adds. Wording follows the UI design
 * bible §10 and, where it has none, the library grouping spec. Older app strings are not held here.
 */
export type UiLanguage = 'en' | 'it';

export interface LibraryStrings {
  view: string; close: string; back: string; order: string;
  groupBy: string; sortBy: string;
  author: string; publicationYear: string; title: string; publicationDate: string;
  ascending: string; descending: string;
  unknownAuthor: string; unknownYear: string;
  libraryHeading(count: number): string;
  books(count: number): string;
  booksInLibrary(count: number): string;
  /** A series position, which may be fractional, with the language's decimal separator. */
  bookNumber(position: number): string;
}

/** Counted book nouns. Only the `one` and `other` plural categories are reachable for library sizes. */
function bookCounter(language: UiLanguage, one: string, other: string): (count: number) => string {
  const rules = new Intl.PluralRules(language);
  return (count) => `${count} ${rules.select(count) === 'one' ? one : other}`;
}

const englishBooks = bookCounter('en', 'book', 'books');
const italianBooks = bookCounter('it', 'libro', 'libri');
const englishPosition = new Intl.NumberFormat('en');
const italianPosition = new Intl.NumberFormat('it');

export const CATALOG: Record<UiLanguage, LibraryStrings> = {
  en: {
    view: 'View', close: 'Close', back: 'Back', order: 'Order',
    groupBy: 'Group by', sortBy: 'Sort by',
    author: 'Author', publicationYear: 'Publication year', title: 'Title', publicationDate: 'Publication date',
    ascending: 'Ascending', descending: 'Descending',
    unknownAuthor: 'Unknown author', unknownYear: 'Unknown year',
    libraryHeading: (count) => `Library · ${englishBooks(count)}`,
    books: englishBooks,
    booksInLibrary: (count) => `${englishBooks(count)} in your library`,
    bookNumber: (position) => `Book ${englishPosition.format(position)}`,
  },
  it: {
    view: 'Vista', close: 'Chiudi', back: 'Indietro', order: 'Ordine',
    groupBy: 'Raggruppa per', sortBy: 'Ordina per',
    author: 'Autore', publicationYear: 'Anno di pubblicazione', title: 'Titolo', publicationDate: 'Data di pubblicazione',
    ascending: 'Crescente', descending: 'Decrescente',
    unknownAuthor: 'Autore sconosciuto', unknownYear: 'Anno sconosciuto',
    libraryHeading: (count) => `Libreria · ${italianBooks(count)}`,
    books: italianBooks,
    booksInLibrary: (count) => `${italianBooks(count)} nella tua libreria`,
    bookNumber: (position) => `Libro ${italianPosition.format(position)}`,
  },
};

/** Fixed to English whatever the device language is; choosing a language is a later increment. */
export const UI_LANGUAGE: UiLanguage = 'en';

export const strings: LibraryStrings = CATALOG[UI_LANGUAGE];
