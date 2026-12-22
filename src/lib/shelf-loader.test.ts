/* SPDX-License-Identifier: MPL-2.0 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shelfLoader } from './shelf-loader';
import type { LibraryEntry } from './model';
import { appendChange, emptyJournal, type Change, type Journal } from './sync/journal';

const book = 'a'.repeat(64);
const other = 'b'.repeat(64);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const live = (bookId: string, title: string): Change =>
  ({ kind: 'book', bookId, value: { title, author: 'A', filename: 'x.epub' } });
const tombstone = (bookId: string): Change => ({ kind: 'book', bookId, value: null });
const journalOf = (...entries: [Change, number, number[]?][]): Journal => entries.reduce(
  (journal, [change, n, parents = []]) => appendChange(journal, change, uuid(n), parents.map(uuid)), emptyJournal());

const localEntry = (id: string, title: string): LibraryEntry => ({
  id, title, author: 'A', filename: 'x.epub',
  titleSort: null, authors: null, published: null, series: null, seriesIndex: null, language: null,
});

function setup() {
  const state = {
    local: [] as LibraryEntry[],
    journal: emptyJournal(),
    pending: false,
    journalError: undefined as Error | undefined,
  };
  const load = shelfLoader({
    list: async () => state.local,
    journal: {
      loadObserved: async () => {
        if (state.journalError) throw state.journalError;
        return { revision: 1, journal: state.journal, observed: {}, pending: state.pending };
      },
    },
  });
  const titles = async () => (await load()).map(entry => entry.book.title);
  return { state, load, titles };
}

afterEach(() => vi.restoreAllMocks());

describe('shelfLoader', () => {
  it('merges local books and journal books', async () => {
    const t = setup();
    t.state.local = [localEntry(book, 'Held')];
    t.state.journal = journalOf([live(other, 'Cloud'), 1]);

    expect((await t.load()).map(entry => entry.origin)).toEqual(['local', 'journal']);
  });

  it('keeps conflicted and removed books off the shelf', async () => {
    const t = setup();
    t.state.journal = journalOf(
      [live(book, 'old'), 1], [tombstone(book), 2, [1]],
      [live(other, 'x'), 3], [live(other, 'y'), 4],
    );

    expect(await t.load()).toEqual([]);
  });

  it('keeps the last journal part when the journal cannot be read, and reports it', async () => {
    const t = setup();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    t.state.journal = journalOf([live(book, 'Cloud'), 1]);
    await t.load();
    t.state.journalError = new Error('journal');
    t.state.local = [localEntry(other, 'Held')];

    expect(await t.titles()).toEqual(['Held', 'Cloud']);
    expect(log).toHaveBeenCalledWith(expect.any(String), t.state.journalError);
  });

  it('shows local books when the journal fails on the first load', async () => {
    const t = setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    t.state.journalError = new Error('journal');
    t.state.local = [localEntry(other, 'Held')];

    expect(await t.titles()).toEqual(['Held']);
    t.state.journalError = undefined;
    t.state.journal = journalOf([live(book, 'Cloud'), 1]);
    t.state.pending = true;
    expect(await t.titles()).toEqual(['Held', 'Cloud']);
  });

  it('keeps the last journal part while capture is pending and refreshes the local books', async () => {
    const t = setup();
    t.state.journal = journalOf([live(book, 'Before'), 1]);
    await t.load();
    t.state.journal = emptyJournal();
    t.state.pending = true;
    t.state.local = [localEntry(other, 'New')];

    expect(await t.titles()).toEqual(['New', 'Before']);
  });

  // Native removal commits its tombstone directly, but later uncaptured work (an import,
  // reading progress) can be pending by the time the shelf is next read.
  it('does not bring back a removed book while capture is pending', async () => {
    const t = setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    t.state.journal = journalOf([live(book, 'Removed'), 1], [live(other, 'Cloud'), 2]);
    await t.load();
    t.state.journal = journalOf([live(book, 'Removed'), 1], [tombstone(book), 3, [1]]);
    t.state.pending = true;

    expect(await t.titles()).toEqual(['Cloud']);
    t.state.journalError = new Error('journal');
    expect(await t.titles()).toEqual(['Cloud']);
    t.state.local = [localEntry(book, 'Imported again')];
    expect(await t.titles()).toEqual(['Imported again', 'Cloud']);
  });

  it('shows the stored journal when capture is pending on the first load', async () => {
    const t = setup();
    t.state.journal = journalOf([live(book, 'Stored'), 1]);
    t.state.pending = true;

    expect(await t.titles()).toEqual(['Stored']);
  });

  it('rejects with the cause when the library list cannot be read', async () => {
    const cause = new Error('storage');
    const load = shelfLoader({
      list: async () => { throw cause; },
      journal: { loadObserved: async () => ({ revision: 1, journal: emptyJournal(), observed: {}, pending: false }) },
    });

    await expect(load()).rejects.toBe(cause);
  });
});
