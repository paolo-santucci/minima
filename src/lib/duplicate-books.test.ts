// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { copiesOf } from './duplicate-books';
import type { LibraryBook } from './library-view';

const author = (name: string) => ({ name, sort: name });
const book = (id: string, over: Partial<LibraryBook> = {}): LibraryBook =>
  ({ id, title: 'Emma', titleSort: 'Emma', authors: [author('Jane Austen')], published: null, series: null, seriesIndex: null, ...over });
const ids = (kept: LibraryBook, ...others: LibraryBook[]) => copiesOf(kept, [kept, ...others]).map(({ id }) => id);

describe('copiesOf', () => {
  it('finds every other book with the same title and author', () => {
    expect(ids(book('a'), book('b'), book('c'), book('d', { title: 'Persuasion' }))).toEqual(['b', 'c']);
  });

  it.each<[string, Partial<LibraryBook>]>([
    ['case, accents and punctuation of the title', { title: ' ÉMMA. ' }],
    ['the order of the author’s names', { authors: [author('Austen, Jane')] }],
    ['the publication date', { published: '1815' }],
    ['a series that only one copy declares', { series: 'Novels', seriesIndex: 4 }],
  ])('ignores %s', (_name, over) => expect(ids(book('a'), book('b', over))).toEqual(['b']));

  it.each<[string, Partial<LibraryBook>, Partial<LibraryBook>]>([
    ['another author', {}, { authors: [author('Alexander McCall Smith')] }],
    ['an author only one of them names', {}, { authors: [] }],
    ['another volume of the series', { series: 'Works', seriesIndex: 1 }, { series: 'Works', seriesIndex: 2 }],
    ['no title to compare', { title: '…' }, { title: '—' }],
  ])('keeps apart books with %s', (_name, one, other) => expect(ids(book('a', one), book('b', other))).toEqual([]));

  it('compares the authors in any order', () => {
    const [one, two] = [author('Neil Gaiman'), author('Terry Pratchett')];
    expect(ids(book('a', { authors: [one, two] }), book('b', { authors: [two, one] }))).toEqual(['b']);
  });
});
