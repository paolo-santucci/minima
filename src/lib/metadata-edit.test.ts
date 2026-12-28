/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { editOf, fieldsOf, formatAuthors, parseAuthors, type EditableBook, type MetadataFields } from './metadata-edit';

const book = (over: Partial<EditableBook> = {}): EditableBook => ({
  title: 'Good Omens', author: 'Terry Pratchett, Neil Gaiman',
  authors: [{ name: 'Terry Pratchett', sort: 'Pratchett, Terry' }, { name: 'Neil Gaiman', sort: 'Gaiman, Neil' }],
  published: '1990-05-01', series: 'Saga', seriesIndex: 1.5, ...over,
});
const shown = fieldsOf(book(), '.');
const edit = (typed: Partial<MetadataFields>) => editOf(shown, { ...shown, ...typed });
const changes = (typed: Partial<MetadataFields>) => {
  const result = edit(typed);
  return result.kind === 'changes' ? result.changes : result.problems;
};

describe('the author notation of Calibre', () => {
  it.each([
    ['one name', ['Umberto Eco'], 'Umberto Eco'],
    ['two names', ['Terry Pratchett', 'Neil Gaiman'], 'Terry Pratchett & Neil Gaiman'],
    ['a name with a comma', ['Eco, Umberto', 'Ann Lee'], 'Eco, Umberto & Ann Lee'],
    ['an ampersand inside a name', ['Smith & Sons', 'Ann Lee'], 'Smith && Sons & Ann Lee'],
    ['no name', [], ''],
  ])('writes and reads back %s', (_name, names, text) => {
    expect(formatAuthors(names)).toBe(text);
    expect(parseAuthors(text)).toEqual(names);
  });

  it('needs no spaces and ignores empty names and extra blanks', () => {
    expect(parseAuthors(' A  B&C & & D &')).toEqual(['A B', 'C', 'D']);
  });
});

describe('the fields of a book', () => {
  it('shows the year alone and the number with the separator of the language', () => {
    expect(fieldsOf(book(), ',')).toEqual({
      title: 'Good Omens', authors: 'Terry Pratchett & Neil Gaiman', year: '1990', series: 'Saga', number: '1,5',
    });
  });

  it('shows what a book without catalog metadata has', () => {
    const bare = book({ author: 'Terry Pratchett', authors: null, published: null, series: null, seriesIndex: null });
    expect(fieldsOf(bare, '.')).toEqual({ title: 'Good Omens', authors: 'Terry Pratchett', year: '', series: '', number: '' });
    expect(fieldsOf({ ...bare, author: '' }, '.').authors).toBe('');
  });

  it('shows no year for the date Calibre writes when there is none', () => {
    expect(fieldsOf(book({ published: '0101-01-01' }), '.').year).toBe('');
  });
});

describe('what the reader changed', () => {
  it('is nothing when no field was touched, so the full date stays', () => {
    expect(changes({})).toEqual({});
    expect(changes({ title: ' Good  Omens ' })).toEqual({});
  });

  it('carries each field on its own', () => {
    expect(changes({ title: ' Buona  Apocalisse ' })).toEqual({ title: 'Buona Apocalisse' });
    expect(changes({ authors: 'Neil Gaiman' })).toEqual({ authors: ['Neil Gaiman'] });
    expect(changes({ year: '1991' })).toEqual({ published: '1991' });
    expect(changes({ series: 'Ciclo' })).toEqual({ series: 'Ciclo' });
    expect(changes({ number: '2' })).toEqual({ seriesIndex: 2 });
  });

  it('reads a number with a comma or a point', () => {
    expect(changes({ number: '2,5' })).toEqual({ seriesIndex: 2.5 });
    expect(changes({ number: '2.5' })).toEqual({ seriesIndex: 2.5 });
    expect(changes({ number: '0' })).toEqual({ seriesIndex: 0 });
  });

  it('clears an emptied field', () => {
    expect(changes({ authors: '', year: '', number: '' })).toEqual({ authors: [], published: null, seriesIndex: null });
  });

  it('drops the number with the series, whatever it says', () => {
    expect(changes({ series: '', number: 'x' })).toEqual({ series: null });
  });

  it.each([
    [{ title: '  ' }, { title: 'title-missing' }],
    [{ title: 'è'.repeat(2049) }, { title: 'too-long' }],
    [{ authors: 'x'.repeat(1025) }, { authors: 'too-long' }],
    [{ authors: Array(33).fill('A').join('&') }, { authors: 'too-long' }],
    [{ year: '90' }, { year: 'not-a-year' }],
    [{ year: '1990-05' }, { year: 'not-a-year' }],
    [{ series: 'x'.repeat(1025) }, { series: 'too-long' }],
    [{ number: '-1' }, { number: 'not-a-number' }],
    [{ number: 'two' }, { number: 'not-a-number' }],
    [{ number: '1000001' }, { number: 'not-a-number' }],
    [{ title: '', year: 'x' }, { title: 'title-missing', year: 'not-a-year' }],
  ])('refuses %o', (typed, problems) => {
    expect(edit(typed)).toEqual({ kind: 'invalid', problems });
  });
});
