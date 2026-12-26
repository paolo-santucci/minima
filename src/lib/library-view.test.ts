// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { arrangeLibrary, type LibraryBook, type LibraryView } from './library-view';
import { toLibraryBook } from './library-entry';

function book(id: string, over: Partial<LibraryBook> = {}): LibraryBook {
  return { id, title: id, titleSort: id, authors: [], published: null, series: null, seriesIndex: null, ...over };
}
const view = (over: Partial<LibraryView> = {}): LibraryView => ({ groupBy: 'author', sortBy: 'published', descending: false, ...over });
const ids = (cards: ReturnType<typeof arrangeLibrary>[number]['cards']) => cards.map((c) => (c.kind === 'book' ? c.book.id : `[${c.name}:${c.books.map((b) => b.id).join(',')}]`));
const eco = { name: 'Umberto Eco', sort: 'Eco, Umberto' };
const calvino = { name: 'Italo Calvino', sort: 'Calvino, Italo' };
const ecoFirst = [{ name: 'Èmile Zola', sort: 'Zola, Émile' }];

describe('library grouping', () => {
  it('groups by the first author sort name, A to Z, unknown author last', () => {
    const groups = arrangeLibrary([
      book('a', { authors: [eco, calvino] }),
      book('b', { authors: [calvino] }),
      book('c'),
      book('d', { authors: ecoFirst }),
    ], view(), 'en');
    expect(groups.map((g) => g.label)).toEqual(['Italo Calvino', 'Umberto Eco', 'Èmile Zola', null]);
    expect(groups.map((g) => ids(g.cards))).toEqual([['b'], ['a'], ['d'], ['c']]);
  });

  it('groups by publication year, newest first, unknown year last', () => {
    const groups = arrangeLibrary([
      book('a', { published: '1980-10-03' }), book('b', { published: '2001' }), book('c'), book('d', { published: '1980' }),
    ], view({ groupBy: 'year' }), 'en');
    expect(groups.map((g) => g.label)).toEqual(['2001', '1980', null]);
    expect(ids(groups[1].cards)).toEqual(['d', 'a']);
  });

  it('groups by title letter ranges after removing diacritics, with # last', () => {
    const groups = arrangeLibrary([
      book('a', { titleSort: 'Álbum' }), book('b', { titleSort: 'Cane' }), book('c', { titleSort: 'zeta' }),
      book('d', { titleSort: '1984' }), book('e', { titleSort: 'Dune' }),
    ], view({ groupBy: 'title', sortBy: 'title' }), 'en');
    expect(groups.map((g) => g.label)).toEqual(['A–C', 'D–F', 'V–Z', '#']);
    expect(ids(groups[0].cards)).toEqual(['a', 'b']);
  });
});

describe('one author under two sort names', () => {
  // A book another device has not described yet carries the plain name as its sort name.
  const described = { name: 'Susan Sontag', sort: 'Sontag, Susan' };
  const plain = { name: 'Susan Sontag', sort: 'Susan Sontag' };
  const simmons = { name: 'Dan Simmons', sort: 'Simmons, Dan' };

  it('is one group, placed by the declared sort name, in either input order', () => {
    const books = [book('photography', { authors: [described] }), book('pain', { authors: [plain] }), book('ilium', { authors: [simmons] })];
    for (const input of [books, [...books].reverse()]) {
      const groups = arrangeLibrary(input, view({ sortBy: 'title' }), 'en');
      expect(groups.map((g) => g.label)).toEqual(['Dan Simmons', 'Susan Sontag']);
      expect(ids(groups[1].cards)).toEqual(['pain', 'photography']);
    }
  });

  it('is one group when two books declare different sort names', () => {
    const groups = arrangeLibrary([book('a', { authors: [described] }), book('b', { authors: [{ ...described, sort: 'Sontag, S.' }] })], view(), 'en');
    expect(groups).toHaveLength(1);
  });

  it('sorts both books by the declared name inside another grouping', () => {
    const groups = arrangeLibrary([
      book('a', { authors: [plain], published: '2003' }), book('b', { authors: [described], published: '2003' }), book('c', { authors: [{ name: 'Zadie Smith', sort: 'Smith, Zadie' }], published: '2003' }),
    ], view({ groupBy: 'year', sortBy: 'author' }), 'en');
    expect(ids(groups[0].cards)).toEqual(['c', 'a', 'b']);
  });
});

describe('library sorting', () => {
  const one = (extra: Partial<LibraryBook>[], v: Partial<LibraryView>) =>
    ids(arrangeLibrary(extra.map((e, i) => book(String(i), { authors: [eco], ...e })), view(v), 'en')[0].cards);

  it('sorts by publication date then title, undated last even when reversed', () => {
    const books = [{ titleSort: 'b', published: '1990' }, { titleSort: 'a', published: '1990' }, { titleSort: 'x' }, { titleSort: 'c', published: '1985-04' }];
    expect(one(books, {})).toEqual(['3', '1', '0', '2']);
    expect(one(books, { descending: true })).toEqual(['0', '1', '3', '2']);
  });

  it('sorts by author then date, and by title then author, accent- and case-insensitively', () => {
    expect(one([{ titleSort: 'Élan' }, { titleSort: 'eagle' }, { titleSort: 'Ebro' }], { sortBy: 'title' })).toEqual(['1', '2', '0']);
    expect(one([{ authors: [eco], published: '2000' }, { authors: [calvino], published: '2010' }], { groupBy: 'title', sortBy: 'author' })).toEqual(['1', '0']);
  });
});

describe('series folders', () => {
  it('shows a folder only when two or more books of the series exist', () => {
    const groups = arrangeLibrary([
      book('s1', { authors: [eco], series: 'Saga', seriesIndex: 1 }),
      book('lone', { authors: [eco], series: 'Solo', seriesIndex: 1 }),
    ], view(), 'en');
    expect(ids(groups[0].cards)).toEqual(['lone', 's1']);
  });

  it('orders a folder by index, unindexed after by title, and places it by its lowest-positioned book', () => {
    const groups = arrangeLibrary([
      book('n2', { authors: [eco], series: ' saga ', seriesIndex: 2, published: '1990' }),
      book('n1', { authors: [calvino], series: 'Saga', seriesIndex: 1, published: '2000' }),
      book('z', { authors: [eco], series: 'SAGA', titleSort: 'z' }),
      book('a', { authors: [eco], series: 'Saga', titleSort: 'a' }),
      book('dup', { authors: [eco], series: 'Saga', seriesIndex: 2, titleSort: 'a' }),
    ], view(), 'en');
    expect(groups.map((g) => g.label)).toEqual(['Italo Calvino']);
    expect(ids(groups[0].cards)).toEqual(['[Saga:n1,dup,n2,a,z]']);
  });
});

describe('library view edge cases', () => {
  const groupIds = (books: LibraryBook[], v: Partial<LibraryView>) =>
    arrangeLibrary(books, view(v), 'en').map((g) => ({ label: g.label, cards: ids(g.cards) }));
  const everyView = (['author', 'year', 'title'] as const).flatMap((groupBy) =>
    (['published', 'author', 'title'] as const).flatMap((sortBy) =>
      [false, true].map((descending) => ({ groupBy, sortBy, descending }))));

  it('keys a series card by the folded name and names it after its lead book', () => {
    const cards = arrangeLibrary([
      book('b', { series: 'little women ', seriesIndex: 2 }),
      book('a', { series: 'Little Women', seriesIndex: 1 }),
      book('c', { series: 'Líttle Women', seriesIndex: 3 }),
    ], view(), 'en').flatMap((g) => g.cards);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ kind: 'series', key: 'little women', name: 'Little Women' });
  });

  it('treats a whitespace-only series as no series', () => {
    const groups = groupIds([book('a', { series: '   ' }), book('b', { series: '   ' })], {});
    expect(groups).toEqual([{ label: null, cards: ['a', 'b'] }]);
  });

  it.each(['author', 'title'] as const)('reverses cards within a group only when sorting descending by %s', (sortBy) => {
    const books = [
      book('a', { authors: [calvino] }),
      book('b', { authors: [calvino] }),
      book('s1', { authors: [eco], series: 'Saga', seriesIndex: 1 }),
      book('s2', { authors: [eco], series: 'Saga', seriesIndex: 2 }),
      book('z', { authors: [eco] }),
    ];
    expect(groupIds(books, { sortBy })).toEqual([
      { label: 'Italo Calvino', cards: ['a', 'b'] },
      { label: 'Umberto Eco', cards: ['[Saga:s1,s2]', 'z'] },
    ]);
    expect(groupIds(books, { sortBy, descending: true })).toEqual([
      { label: 'Italo Calvino', cards: ['b', 'a'] },
      { label: 'Umberto Eco', cards: ['z', '[Saga:s1,s2]'] },
    ]);
  });

  it('keeps folder members in series order for every view', () => {
    const indexes: [string, number | null][] = [
      ['none', null], ['huge', 100000], ['three-b', 3], ['two', 2], ['neg', -1], ['three-a', 3], ['half', 1.5], ['zero', 0],
    ];
    const books = indexes.map(([id, seriesIndex]) => book(id, { series: 'Saga', seriesIndex }));
    for (const v of everyView) {
      const cards = arrangeLibrary(books, v, 'en').flatMap((g) => g.cards);
      expect(ids(cards), JSON.stringify(v)).toEqual(['[Saga:neg,zero,half,two,three-a,three-b,huge,none]']);
    }
  });

  it('places a folder under its lead book year and first author', () => {
    const books = [
      book('second', { authors: [calvino], published: '2000', series: 'Saga', seriesIndex: 2 }),
      book('lead', { authors: [eco, calvino], published: '1980', series: 'Saga', seriesIndex: 1 }),
    ];
    expect(groupIds(books, { groupBy: 'year' })).toEqual([{ label: '1980', cards: ['[Saga:lead,second]'] }]);
    expect(groupIds(books, { groupBy: 'author' })).toEqual([{ label: 'Umberto Eco', cards: ['[Saga:lead,second]'] }]);
  });

  it('arranges an empty, a single-book and an undated library', () => {
    expect(groupIds([], {})).toEqual([]);
    expect(groupIds([book('a')], {})).toEqual([{ label: null, cards: ['a'] }]);
    expect(groupIds([book('b'), book('a')], { groupBy: 'year' })).toEqual([{ label: null, cards: ['a', 'b'] }]);
  });
});

describe('books that are not on this device', () => {
  const austen = { author: 'Jane Austen', filename: 'x.epub' };
  const books = [
    book('a', { series: 'Novels', seriesIndex: 1 }),
    book('b', { series: 'Novels', seriesIndex: 2 }),
    toLibraryBook({ id: 'c', title: 'c', ...austen, series: 'Novels', seriesIndex: 3, published: '1815-12-23' }),
  ];

  it('joins the series folder of the local books', () => {
    const [group, ...rest] = arrangeLibrary(books, view({ groupBy: 'title' }), 'en').flatMap((g) => g.cards);

    expect(rest).toEqual([]);
    expect(ids([group])).toEqual(['[Novels:a,b,c]']);
  });

  it('is grouped by its published year', () => {
    const groups = arrangeLibrary([book('d'), toLibraryBook({ id: 'e', title: 'e', ...austen, published: '1815' })],
      view({ groupBy: 'year' }), 'en');

    expect(groups.map((g) => g.label)).toEqual(['1815', null]);
  });
});
