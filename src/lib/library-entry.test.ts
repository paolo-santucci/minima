/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { toLibraryBook } from './library-entry';
import type { LibraryEntry } from './model';

const entry = (fields: Partial<LibraryEntry> = {}): LibraryEntry => ({
  id: 'a', title: 'The Emma', author: 'Jane Austen', filename: 'emma.epub',
  titleSort: null, authors: null, published: null, series: null, seriesIndex: null, language: null,
  ...fields,
});

describe('toLibraryBook', () => {
  it('keeps the stored sort title and authors and drops non-arrangement fields', () => {
    const authors = [{ name: 'J. Austen', sort: 'Austen, J.' }];

    expect(toLibraryBook(entry({ titleSort: 'Emma, The', authors, language: 'en' }))).toStrictEqual({
      id: 'a', title: 'The Emma', titleSort: 'Emma, The', authors,
      published: null, series: null, seriesIndex: null,
    });
  });

  it('falls back to the title when there is no sort title', () => {
    expect(toLibraryBook(entry()).titleSort).toBe('The Emma');
  });

  it.each([null, []])('falls back to the author string when authors is %j', (authors) => {
    expect(toLibraryBook(entry({ authors })).authors).toEqual([{ name: 'Jane Austen', sort: 'Jane Austen' }]);
  });

  it.each(['', '   '])('gives no authors for the blank author %j', (author) => {
    expect(toLibraryBook(entry({ author })).authors).toEqual([]);
  });

  it.each(['0101', '0101-01', '0101-01-01', null])('treats published %j as no date', (published) => {
    expect(toLibraryBook(entry({ published })).published).toBeNull();
  });

  it.each(['0100', '1010', '1813-01-01'])('keeps published %j', (published) => {
    expect(toLibraryBook(entry({ published })).published).toBe(published);
  });

  it('copies the series and a zero series position', () => {
    expect(toLibraryBook(entry({ series: 'Novels', seriesIndex: 0 }))).toMatchObject({ series: 'Novels', seriesIndex: 0 });
  });
});
