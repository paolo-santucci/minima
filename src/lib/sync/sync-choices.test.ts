/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import type { CatalogAvailability, CatalogAvailabilityEntry } from './catalog-availability';
import { syncChoices } from './sync-choices';

const metadata = (title: string) => ({ title, author: 'A', filename: 'book.epub' });
const version = (operationId: string, title: string | null) => ({ operationId, metadata: title === null ? null : metadata(title) });
const entry = (bookId: string, extra: object = {}) => ({
  bookId, status: 'live', local: 'native', removed: false, pendingCapture: false, versions: [version(bookId + '-1', 'Emma')], ...extra,
}) as unknown as CatalogAvailabilityEntry;
const catalog = (...entries: CatalogAvailabilityEntry[]) => ({ revision: 3, entries }) as unknown as CatalogAvailability;
const conflicted = (extra: object = {}) => entry('b1', { status: 'conflict', versions: [version('op-1', 'Emma'), version('op-2', 'Emma, revised')], ...extra });

describe('sync choices', () => {
  it('is empty without a catalog, or when nothing competes', () => {
    expect(syncChoices(null, { b1: ['h1'] })).toEqual([]);
    expect(syncChoices(catalog(entry('b1')), {})).toEqual([]);
  });

  it('lists a book once, before its highlights, by a title the reader knows', () => {
    expect(syncChoices(catalog(conflicted()), { b1: ['h1', 'h2'] })).toEqual([
      { key: 'b1', bookId: 'b1', highlightId: null, title: 'Emma', detail: 'Two versions of the book' },
      { key: 'b1/h1', bookId: 'b1', highlightId: 'h1', title: 'Emma', detail: 'Two versions of a highlight' },
      { key: 'b1/h2', bookId: 'b1', highlightId: 'h2', title: 'Emma', detail: 'Two versions of a highlight' },
    ]);
  });

  it('leaves out what cannot be decided now: a removed book, or one with a capture pending', () => {
    for (const extra of [{ removed: true }, { pendingCapture: true }]) {
      expect(syncChoices(catalog(conflicted(extra)), { b1: ['h1'] })).toEqual([]);
    }
  });

  it('names a book without a title by its file, and one without metadata as untitled', () => {
    expect(syncChoices(catalog(entry('b1', { versions: [version('x', ' ')] })), { b1: ['h1'] })[0].title).toBe('book.epub');
    expect(syncChoices(catalog(entry('b1', { versions: [version('x', null)] })), { b1: ['h1'] })[0].title).toBe('Untitled book');
  });
});
