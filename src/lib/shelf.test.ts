/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { buildShelf, type ShelfEntry, type ShelfInput } from './shelf';
import type { LibraryEntry } from './model';
import type { RemoteBookMetadata } from './remote-extraction';
import type { ShelfRow, SourceMatch, SourcePresence } from './sync/remote-library';
import type { BookValue } from './sync/journal';

const id = 'a'.repeat(64);
const file = { path: 'Books/emma.epub', revision: 'r1' };

const local = (fields: Partial<LibraryEntry> = {}): LibraryEntry => ({
  id, title: 'Emma', author: 'Jane Austen', filename: 'emma.epub',
  titleSort: null, authors: null, published: null, series: null, seriesIndex: null, language: null, ...fields,
});
const value = (fields: Partial<BookValue> = {}): BookValue => ({
  title: 'Emma', author: 'Jane Austen', filename: 'emma.epub', sources: [], ...fields,
});
const metadata = (fields: Partial<RemoteBookMetadata> = {}): RemoteBookMetadata => ({
  title: 'Emma', author: 'Jane Austen', subtitle: null, titleSort: 'Emma', authors: [], published: null, series: null,
  seriesIndex: null, publisher: null, language: null, isbn10: null, isbn13: null, subjects: [], pages: null, ...fields,
});
const row = (fields: Partial<ShelfRow> = {}): ShelfRow => ({
  ...file, size: 10, status: 'ready', metadata: metadata(), thumbnail: true, ...fields,
});
const match = (presence: SourcePresence, rows = presence === 'listed' ? [file] : []): SourceMatch =>
  ({ bookId: id, presence, rows, objectConfirmed: false });

interface Given {
  local?: LibraryEntry[];
  live?: [string, BookValue][];
  conflicted?: string[];
  removed?: [string, { path: string; revision: string }[]][];
  rows?: ShelfRow[];
  scope?: ShelfInput['found']['scope'];
  matches?: SourceMatch[];
}
const shelf = (given: Given): ShelfEntry[] => buildShelf({
  local: given.local ?? [],
  journal: { live: new Map(given.live), conflicted: new Set(given.conflicted), removed: new Map(given.removed) },
  found: { scope: given.scope ?? 'current', rows: given.rows ?? [] },
  matches: given.matches ?? [],
});
const origins = (entries: ShelfEntry[]) => entries.map(entry => entry.origin);

describe('buildShelf decision table', () => {
  it.each<[string, Given]>([
    ['1: held, no sources', { live: [[id, value()]] }],
    ['2: held, source listed', { live: [[id, value()]], rows: [row()], matches: [match('listed')] }],
    ['3 and 4: held, source absent', { live: [[id, value()]], matches: [match('absent')] }],
    ['5: held, presence unknown', { live: [[id, value()]], matches: [match('unknown')] }],
  ])('row %s: one local card', (_name, given) => {
    const entries = shelf({ ...given, local: [local()] });

    expect(origins(entries)).toEqual(['local']);
    expect(entries[0]).toMatchObject({ key: id, bookId: id, entry: local(), book: { id, title: 'Emma' } });
  });

  it('row 6: a listed journal book is one cloud card with its rows and thumbnail', () => {
    const entries = shelf({ live: [[id, value()]], rows: [row()], matches: [match('listed')] });

    expect(entries).toEqual([expect.objectContaining(
      { origin: 'journal', key: id, bookId: id, rows: [file], thumbnail: file })]);
  });

  it('row 6: takes the thumbnail of the first matched row that has one', () => {
    const second = { path: 'Other/emma.epub', revision: 'r2' };
    const entries = shelf({
      live: [[id, value()]],
      rows: [row({ thumbnail: false }), row(second)],
      matches: [match('listed', [file, second])],
    });

    expect(entries).toEqual([expect.objectContaining({ rows: [file, second], thumbnail: second })]);
  });

  it.each(['absent', 'unknown'] as const)('row 7: %s presence gives a cloud card without rows or cover', presence => {
    const [entry, ...rest] = shelf({ live: [[id, value()]], matches: [match(presence)] });

    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ origin: 'journal', rows: [] });
    expect(entry).not.toHaveProperty('thumbnail');
  });

  it('row 8: a ready unmatched file is a found card that never takes a book id', () => {
    const [entry] = shelf({ rows: [row()] });

    expect(entry).toMatchObject({
      origin: 'found', key: 'file:r1:Books/emma.epub', file: { ...file, size: 10 }, fileName: 'emma.epub',
      unsupported: false, thumbnail: file, book: { id: 'file:r1:Books/emma.epub', title: 'Emma' },
    });
    expect(entry).not.toHaveProperty('bookId');
    expect(entry.key).not.toMatch(/^[0-9a-f]{64}$/);
  });

  it.each(['pending', 'failed'] as const)('row 9: a %s file has no card', status => {
    expect(shelf({ rows: [row({ status, metadata: undefined })] })).toEqual([]);
  });

  it('row 10: an unsupported file without a title is named after the file', () => {
    const [entry] = shelf({
      rows: [row({ status: 'unsupported', revision: '', metadata: undefined, thumbnail: false })],
    });

    expect(entry).toMatchObject({
      origin: 'found', unsupported: true, key: 'file::Books/emma.epub', book: { title: 'emma.epub', authors: [] },
    });
    expect(entry).not.toHaveProperty('thumbnail');
  });

  it('row 11: a swept row leaves no card', () => {
    expect(shelf({ rows: [] })).toEqual([]);
  });

  it('row 12: a removed book that is not held, and the rows of its last sources, give no card', () => {
    expect(shelf({ removed: [[id, [file]]], rows: [row()], matches: [match('listed')] })).toEqual([]);
  });

  it.each([
    ['removed', { removed: [[id, []]] as [string, []][] }, false],
    ['held', { local: [local()] }, false],
    ['unknown', {}, true],
  ])('a downloaded, unlinked file of a %s book is offered: %s', (_name, given, offered) => {
    expect(origins(shelf({ ...given, rows: [row({ downloaded: id })] })).includes('found')).toBe(offered);
  });

  it('row 12, held: a book present on this device is always shown, even if the journal removed it', () => {
    const entries = shelf({ local: [local()], removed: [[id, [file]]], rows: [row()], matches: [match('listed')] });

    expect(origins(entries)).toEqual(['local']);
  });

  it('row 13: a scope that is not current hides found cards and keeps journal cards', () => {
    const entries = shelf({
      scope: 'not-current',
      live: [[id, value()]],
      rows: [row({ path: 'stale.epub' })],
      matches: [match('unknown')],
    });

    expect(origins(entries)).toEqual(['journal']);
  });
});

describe('buildShelf merge', () => {
  it('lets the local book win over the journal for one id', () => {
    const entries = shelf({ local: [local({ title: 'Mine' })], live: [[id, value({ title: 'Theirs' })]] });

    expect(entries.map(entry => entry.book.title)).toEqual(['Mine']);
  });

  it.each<[string, Given]>([
    ['journal', { live: [[id, value()]] }],
    ['local', { local: [local()] }],
    ['removed', { removed: [[id, []]] }],
    ['conflicted', { conflicted: [id] }],
  ])('absorbs a row whose fingerprint is a %s book', (_name, given) => {
    expect(origins(shelf({ ...given, rows: [row({ fingerprint: id })] }))).not.toContain('found');
  });

  it('shows an imported book and the unhashed identical file as two cards', () => {
    expect(origins(shelf({ local: [local()], rows: [row()] }))).toEqual(['local', 'found']);
  });

  it('keeps a rewritten file as a second card beside the book', () => {
    const entries = shelf({
      live: [[id, value()]], rows: [row({ revision: 'r2' })], matches: [match('absent')],
    });

    expect(origins(entries)).toEqual(['journal', 'found']);
  });

  it('gives no card to a conflicted book that is not held, nor to its matched rows', () => {
    expect(shelf({ conflicted: [id], rows: [row()], matches: [match('listed')] })).toEqual([]);
  });

  it('keeps a held conflicted book as a local card', () => {
    expect(origins(shelf({ local: [local()], conflicted: [id] }))).toEqual(['local']);
  });

  it('titles a readable file with a blank title by its name without the extension', () => {
    const [entry] = shelf({ rows: [row({ path: 'A/B/Some.Book.EPUB', metadata: metadata({ title: '  ', titleSort: '' }) })] });

    expect(entry).toMatchObject({ fileName: 'Some.Book.EPUB', book: { title: 'Some.Book', titleSort: 'Some.Book' } });
  });

  it('arranges cloud books by their full metadata', () => {
    const enriched = { published: '1815-12', series: 'Novels', seriesIndex: 2, titleSort: 'Emma, A',
      authors: [{ name: 'J. Austen', sort: 'Austen, J.' }] };
    const expected = expect.objectContaining(enriched);

    expect(shelf({ live: [[id, value(enriched)]] })[0].book).toEqual(expected);
    expect(shelf({ rows: [row({ metadata: metadata(enriched) })] })[0].book).toEqual(expected);
  });

  it('orders journal cards by book id so that the result is deterministic', () => {
    const other = 'b'.repeat(64);

    expect(shelf({ live: [[other, value()], [id, value()]] }).map(entry => entry.key)).toEqual([id, other]);
  });
});
