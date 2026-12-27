/* SPDX-License-Identifier: MPL-2.0 */
import { expect, it } from 'vitest';
import { cloudContents } from './cloud-contents';
import type { RemoteCatalogEntry } from './remote-catalog';
import type { RemovedBookRow } from './removed-books';

const id = (letter: string) => letter.repeat(64);
const entry = (letter: string, titles: (string | null)[]): RemoteCatalogEntry => ({
  bookId: id(letter), status: 'live', observedOperation: null,
  versions: titles.map((title, index) => ({
    operationId: letter + index, metadata: title === null ? null : { id: id(letter), title, author: 'Author', filename: letter + '.epub' },
  })),
});
const removed: RemovedBookRow = { bookId: id('d'), title: 'Gone', author: '', source: 'journal', heads: ['x'], metadata: null };

it('lists by title what is live in any version, and says which removed books still have files', () => {
  const contents = cloudContents({
    entries: [entry('b', ['Ulysses']), entry('a', [null, 'Emma']), entry('c', [' ']), entry('d', [null])],
    held: new Set([id('a')]), removed: [removed, { ...removed, bookId: id('e') }], purged: new Set([id('e')]),
  });
  expect(contents.books.map(({ title, onDevice }) => [title, onDevice])).toEqual([['c.epub', false], ['Emma', true], ['Ulysses', false]]);
  expect(contents.removed.map(({ deleted }) => deleted)).toEqual([false, true]);
});
