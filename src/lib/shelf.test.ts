/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { arrangeLibrary, DEFAULT_LIBRARY_VIEW } from './library-view';
import { buildShelf, type ShelfEntry } from './shelf';
import type { LibraryEntry } from './model';
import { describedBook, withBookDefaults, type BookValue } from './sync/journal';

const id = 'a'.repeat(64);
const other = 'b'.repeat(64);

const local = (fields: Partial<LibraryEntry> = {}): LibraryEntry => ({
  id, title: 'Emma', author: 'Jane Austen', filename: 'emma.epub',
  titleSort: null, authors: null, published: null, series: null, seriesIndex: null, language: null, ...fields,
});
const value = (fields: Partial<BookValue> = {}): BookValue => ({
  title: 'Emma', author: 'Jane Austen', filename: 'emma.epub', ...fields,
});

interface Given {
  local?: LibraryEntry[];
  live?: [string, BookValue][];
  conflicted?: string[];
  removed?: string[];
}
const shelf = (given: Given): ShelfEntry[] => buildShelf({
  local: given.local ?? [],
  journal: { live: new Map(given.live), conflicted: new Set(given.conflicted), removed: new Set(given.removed) },
});
const origins = (entries: ShelfEntry[]) => entries.map(entry => entry.origin);

describe('buildShelf decision table', () => {
  it('a book held on this device is one local card, whatever the journal says', () => {
    const entries = shelf({ local: [local()], live: [[id, value()]] });

    expect(origins(entries)).toEqual(['local']);
    expect(entries[0]).toMatchObject({ key: id, bookId: id, entry: local(), book: { id, title: 'Emma' } });
  });

  it('a live journal book that is not held is one cloud card', () => {
    expect(shelf({ live: [[id, value()]] })).toEqual([
      expect.objectContaining({ origin: 'journal', key: id, bookId: id, book: expect.objectContaining({ id, title: 'Emma' }) }),
    ]);
  });

  it('a removed book that is not held has no card', () => {
    expect(shelf({ removed: [id] })).toEqual([]);
  });

  it('a removed book wins over a stale live head of the same id', () => {
    expect(shelf({ live: [[id, value()]], removed: [id] })).toEqual([]);
  });

  it('a book present on this device is always shown, even if the journal removed it', () => {
    expect(origins(shelf({ local: [local()], removed: [id] }))).toEqual(['local']);
  });

  it('gives no card to a conflicted book that is not held', () => {
    expect(shelf({ live: [[id, value()]], conflicted: [id] })).toEqual([]);
  });

  it('keeps a held conflicted book as a local card', () => {
    expect(origins(shelf({ local: [local()], conflicted: [id] }))).toEqual(['local']);
  });
});

describe('buildShelf merge', () => {
  it('lets the local book win over the journal for one id', () => {
    const entries = shelf({ local: [local({ title: 'Mine' })], live: [[id, value({ title: 'Theirs' })]] });

    expect(entries.map(entry => entry.book.title)).toEqual(['Mine']);
  });

  it('arranges cloud books by their full metadata', () => {
    const enriched = { published: '1815-12', series: 'Novels', seriesIndex: 2, titleSort: 'Emma, A',
      authors: [{ name: 'J. Austen', sort: 'Austen, J.' }] };

    expect(shelf({ live: [[id, value(enriched)]] })[0].book).toEqual(expect.objectContaining(enriched));
  });

  it('orders journal cards by book id so that the result is deterministic', () => {
    expect(shelf({ live: [[other, value()], [id, value()]] }).map(entry => entry.key)).toEqual([id, other]);
  });
});

describe('the same library on two devices', () => {
  const held = ([
    ['Ilium', 'Dan', 'Simmons', 'Ilium', 1], ['Olympos', 'Dan', 'Simmons', 'Ilium', 2],
    ['This Is How You Lose the Time War', 'Amal', 'El-Mohtar', null, null], ['Supergods', 'Grant', 'Morrison', null, null],
    ['On Photography', 'Susan', 'Sontag', null, null], ['Regarding the Pain of Others', 'Susan', 'Sontag', null, null],
  ] as const).map(([title, first, last, series, seriesIndex], index) => local({
    id: String(index).repeat(64), title, author: `${first} ${last}`, filename: `${index}.epub`, titleSort: title,
    authors: [{ name: `${first} ${last}`, sort: `${last}, ${first}` }], series, seriesIndex,
  }));
  /** What the journal carries once the device that holds the books has synchronized. */
  const described = held.map((entry): [string, BookValue] => {
    const { id: bookId, title, author, filename, titleSort, authors, published, series, seriesIndex, language } = entry;
    return [bookId, describedBook({ title, author, filename }, {
      ...withBookDefaults({ title, author, filename }), titleSort, authors, published, series, seriesIndex, language,
    })];
  });
  const arranged = (given: Given) => arrangeLibrary(shelf(given).map(({ book }) => book), DEFAULT_LIBRARY_VIEW, 'it')
    .map(({ label, cards }) => [label, cards.map(card => (card.kind === 'series' ? card.books.map(({ title }) => title) : card.book.title))]);
  const everythingHeld = arranged({ local: held });

  it('puts the authors in order of surname where every book is held', () => {
    expect(everythingHeld).toEqual([
      ['Amal El-Mohtar', ['This Is How You Lose the Time War']], ['Grant Morrison', ['Supergods']],
      ['Dan Simmons', [['Ilium', 'Olympos']]], ['Susan Sontag', ['On Photography', 'Regarding the Pain of Others']],
    ]);
  });

  it.each([
    ['every book is in the cloud', []],
    ['both books of the series are in the cloud', [2, 3, 4]],
    ['one book of the series and one of an author are in the cloud', [0, 2, 4]],
  ])('arranges them the same where %s', (_case, here) => {
    expect(arranged({ local: here.map(index => held[index]), live: described })).toEqual(everythingHeld);
  });
});
