// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import type { BookMetadata } from './model';
import { bookValues, draftNote, entryDetails, renderNewNote, type BookDetails } from './new-note';
import { DEFAULT_SETTINGS } from './settings';

const book: BookMetadata = { id: 'a'.repeat(64), title: 'La "mappa"', author: 'M. Moretti', filename: 'x.epub' };
const details: BookDetails = {
  subtitle: 'Romanzo', authors: [{ name: 'Marco Moretti', sort: 'Moretti, Marco' }, { name: 'Sandro Battisti', sort: 'Battisti, Sandro' }],
  published: '2001-05', publisher: 'Einaudi', language: 'it', series: 'Cicli', seriesIndex: 1.5,
  isbn10: '0306406152', isbn13: '9780306406157', subjects: ['Fiction'], pages: 320,
};
const now = new Date(2026, 0, 2, 23, 59);
const draft = (title = '{{title}}', template = '{{highlights}}', of = book, facts = details) =>
  draftNote(of, [], { ...DEFAULT_SETTINGS, 'obsidian.noteTitleTemplate': title, 'obsidian.noteTemplate': template }, facts, now);

describe('the values of a book', () => {
  it('fills every shared placeholder', () => {
    expect(bookValues(book, details, now)).toEqual({
      title: 'La "mappa"', subtitle: 'Romanzo', authors: ['Marco Moretti', 'Sandro Battisti'],
      author: 'Marco Moretti, Sandro Battisti', author_sort: 'Moretti, Marco', year: '2001', published: '2001-05',
      publisher: 'Einaudi', language: 'it', pages: '320', genres: ['Fiction'], series: 'Cicli', number: '1.5',
      isbn: '0306406152', isbn13: '9780306406157', minima_id: book.id, export_date: '2026-01-02', cover: '',
    });
  });
  it('uses the library author when the EPUB lists none, and nothing for what is unknown', () => {
    const values = bookValues(book, entryDetails(book), now);
    expect(values).toMatchObject({ authors: ['M. Moretti'], author: 'M. Moretti', author_sort: 'M. Moretti', year: '', pages: '', number: '', genres: [] });
    expect(bookValues({ ...book, author: '' }, entryDetails({}), now).authors).toEqual([]);
  });
  it('reads the no-date year as no date', () => {
    expect(bookValues(book, { ...details, published: '0101-01-01' }, now)).toMatchObject({ year: '', published: '' });
  });
});

describe('the file name', () => {
  it('comes from the title template and is safe', () => {
    expect(draft('{{title}} - {{author}}').stem).toBe('La _mappa_ - Marco Moretti, Sandro Battisti');
  });
  it('drops the separator an empty value leaves behind', () => {
    const anonymous = { ...book, title: 'Emma', author: '' };
    expect(draft('{{title}} - {{author}}', undefined, anonymous, entryDetails(anonymous)).stem).toBe('Emma');
    expect(draft('{{author}} - {{title}}', undefined, anonymous, entryDetails(anonymous)).stem).toBe('Emma');
  });
  it('falls back to a fixed name when nothing is left', () => {
    expect(draft('{{subtitle}}', undefined, book, entryDetails(book)).stem).toBe('book');
  });
});

describe('the content', () => {
  it('fills the default template', () => {
    const template = DEFAULT_SETTINGS['obsidian.noteTemplate'];
    const filled = draft(undefined, template);
    expect(renderNewNote({ ...filled, values: { ...filled.values, cover: 'Covers/x.jpg' } }, 'BLOCK')).toBe([
      '---', 'title: "La \\"mappa\\""', 'authors:', '  - "Marco Moretti"', '  - "Sandro Battisti"', 'year: 2001',
      'publisher: "Einaudi"', 'pages: 320', 'genres:', '  - "Fiction"', 'series: "Cicli"', 'number: 1.5',
      'isbn: "0306406152"', 'isbn13: "9780306406157"', 'cover: "Covers/x.jpg"', `minima_id: "${book.id}"`, 'type: book',
      '---', '', '# La "mappa"', '', 'BLOCK', '',
    ].join('\n'));
  });
  it('adds the identity to a frontmatter without it, corrects another value, and adds a frontmatter when there is none', () => {
    const identity = `minima_id: "${book.id}"`;
    expect(renderNewNote(draft(undefined, '---\ntags: x\n---\n{{highlights}}'), 'B')).toBe(`---\ntags: x\n${identity}\n---\nB\n`);
    expect(renderNewNote(draft(undefined, '---\nminima_id: 7\n---\n{{highlights}}'), 'B')).toBe(`---\n${identity}\n---\nB\n`);
    expect(renderNewNote(draft(undefined, 'Hi\n{{highlights}}'), 'B')).toBe(`---\n${identity}\n---\n\nHi\nB\n`);
  });
  it('puts the managed block at the start of its line', () => {
    expect(renderNewNote(draft(undefined, '  {{highlights}}'), '<!-- begin -->\n')).toContain('\n<!-- begin -->\n');
  });
});
