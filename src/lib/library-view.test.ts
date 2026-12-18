// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { arrangeLibrary, type LibraryBook, type LibraryView } from './library-view';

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
