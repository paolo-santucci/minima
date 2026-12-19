/* SPDX-License-Identifier: MPL-2.0 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CATALOG, UI_LANGUAGE, strings, type LibraryStrings } from './strings';

const plain: Record<'en' | 'it', Record<string, string>> = {
  en: {
    view: 'View', close: 'Close', back: 'Back', order: 'Order', groupBy: 'Group by', sortBy: 'Sort by',
    author: 'Author', publicationYear: 'Publication year', title: 'Title', publicationDate: 'Publication date',
    ascending: 'Ascending', descending: 'Descending', unknownAuthor: 'Unknown author', unknownYear: 'Unknown year',
  },
  it: {
    view: 'Vista', close: 'Chiudi', back: 'Indietro', order: 'Ordine', groupBy: 'Raggruppa per', sortBy: 'Ordina per',
    author: 'Autore', publicationYear: 'Anno di pubblicazione', title: 'Titolo', publicationDate: 'Data di pubblicazione',
    ascending: 'Crescente', descending: 'Decrescente', unknownAuthor: 'Autore sconosciuto', unknownYear: 'Anno sconosciuto',
  },
};
const formatters = ['libraryHeading', 'books', 'booksInLibrary', 'bookNumber'] as const;
const counts = (format: (count: number) => string) => [0, 1, 2].map(format);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('string catalog', () => {
  it('defines the same non-empty entries in both languages', () => {
    expect(Object.keys(CATALOG.it).sort()).toEqual(Object.keys(CATALOG.en).sort());
    for (const catalog of [CATALOG.en, CATALOG.it]) {
      for (const value of Object.values(catalog) as LibraryStrings[keyof LibraryStrings][]) {
        expect(typeof value === 'function' ? value(1) : value).not.toBe('');
      }
    }
  });

  it.each(['en', 'it'] as const)('uses the approved %s wording', (language) => {
    const words = Object.fromEntries(
      Object.entries(CATALOG[language]).filter(([key]) => !(formatters as readonly string[]).includes(key)),
    );
    expect(words).toEqual(plain[language]);
  });

  it('formats English counts with plural forms', () => {
    expect(counts(CATALOG.en.books)).toEqual(['0 books', '1 book', '2 books']);
    expect(counts(CATALOG.en.booksInLibrary)).toEqual(
      ['0 books in your library', '1 book in your library', '2 books in your library']);
    expect(counts(CATALOG.en.libraryHeading)).toEqual(['Library · 0 books', 'Library · 1 book', 'Library · 2 books']);
    expect(CATALOG.en.libraryHeading(6)).toBe('Library · 6 books');
  });

  it('formats Italian counts with plural forms', () => {
    expect(counts(CATALOG.it.books)).toEqual(['0 libri', '1 libro', '2 libri']);
    expect(counts(CATALOG.it.booksInLibrary)).toEqual(
      ['0 libri nella tua libreria', '1 libro nella tua libreria', '2 libri nella tua libreria']);
    expect(counts(CATALOG.it.libraryHeading)).toEqual(['Libreria · 0 libri', 'Libreria · 1 libro', 'Libreria · 2 libri']);
    expect(CATALOG.it.libraryHeading(6)).toBe('Libreria · 6 libri');
  });

  it('formats a series position with the language decimal separator', () => {
    expect(CATALOG.en.bookNumber(1.5)).toBe('Book 1.5');
    expect(CATALOG.it.bookNumber(1.5)).toBe('Libro 1,5');
  });

  it('stays English on an Italian device', async () => {
    vi.stubGlobal('navigator', { language: 'it-IT' });
    vi.resetModules();
    const fresh = await import('./strings');
    expect(UI_LANGUAGE).toBe('en');
    expect(fresh.strings.view).toBe('View');
    expect(strings).toBe(CATALOG.en);
  });
});
