/* SPDX-License-Identifier: MPL-2.0 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shelfLoader, type ShelfLoaderPorts } from './shelf-loader';
import type { LibraryEntry } from './model';
import { appendChange, emptyJournal, type Change, type Journal } from './sync/journal';
import type { RemoteShelfPort, ShelfPage, ShelfRow, SourceMatch } from './sync/remote-library';

const book = 'a'.repeat(64);
const other = 'b'.repeat(64);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const source = (name: string) => ({ path: `${name}.epub`, revision: 'r1', size: 10 });
const key = (name: string) => ({ path: `${name}.epub`, revision: 'r1' });
const live = (bookId: string, title: string, sources = [source(title)]): Change =>
  ({ kind: 'book', bookId, value: { title, author: 'A', filename: 'x.epub', sources } });
const tombstone = (bookId: string): Change => ({ kind: 'book', bookId, value: null });
const journalOf = (...entries: [Change, number, number[]?][]): Journal => entries.reduce(
  (journal, [change, n, parents = []]) => appendChange(journal, change, uuid(n), parents.map(uuid)), emptyJournal());

const localEntry = (id: string, title: string): LibraryEntry => ({
  id, title, author: 'A', filename: 'x.epub',
  titleSort: null, authors: null, published: null, series: null, seriesIndex: null, language: null,
});
const foundRow = (name: string): ShelfRow => ({ ...key(name), size: 10, status: 'ready', thumbnail: false });
const page = (rows: ShelfRow[], extra: Partial<ShelfPage> = {}) =>
  ({ ok: true as const, value: { scope: 'current' as const, rows, unread: 0, listingComplete: true, ...extra } });

function setup() {
  const state = {
    local: [] as LibraryEntry[],
    journal: emptyJournal(),
    pending: false,
    journalError: undefined as Error | undefined,
  };
  const shelf = vi.fn<RemoteShelfPort['shelf']>(async () => page([]));
  const matchSources = vi.fn<RemoteShelfPort['matchSources']>(async books => ({
    ok: true,
    value: books.map((b): SourceMatch => ({ bookId: b.bookId, presence: 'absent', rows: [], objectConfirmed: false })),
  }));
  const remote = vi.fn<ShelfLoaderPorts['remoteShelf']>(() => ({ shelf, matchSources }));
  const load = shelfLoader({
    list: async () => state.local,
    journal: {
      loadObserved: async () => {
        if (state.journalError) throw state.journalError;
        return { revision: 1, journal: state.journal, observed: {}, pending: state.pending };
      },
    },
    remoteShelf: remote,
  });
  const titles = async () => (await load()).map(entry => entry.book.title);
  return { state, shelf, matchSources, remote, load, titles };
}

afterEach(() => vi.restoreAllMocks());

describe('shelfLoader', () => {
  it('merges local books, journal books and found files', async () => {
    const t = setup();
    t.state.local = [localEntry(book, 'Held')];
    t.state.journal = journalOf([live(other, 'Cloud'), 1]);
    t.shelf.mockResolvedValue(page([foundRow('Found')]));

    expect((await t.load()).map(entry => entry.origin)).toEqual(['local', 'journal', 'found']);
  });

  it('reads every page of the shelf', async () => {
    const t = setup();
    t.shelf.mockResolvedValueOnce(page([foundRow('One')], { next: key('One') }));
    t.shelf.mockResolvedValueOnce(page([foundRow('Two')]));

    expect(await t.titles()).toEqual(['One', 'Two']);
    expect(t.shelf.mock.calls).toEqual([[undefined], [key('One')]]);
  });

  it('treats a cursor that does not advance as a failed read', async () => {
    const t = setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    t.shelf.mockResolvedValue(page([foundRow('One')], { next: key('One') }));

    expect(await t.titles()).toEqual([]);
    expect(t.shelf).toHaveBeenCalledTimes(2);
  });

  it('matches live, conflicted and removed books that have sources, 500 at a time', async () => {
    const t = setup();
    const many = Array.from({ length: 501 }, (_, i) => i.toString(16).padStart(64, '0'));
    t.state.journal = journalOf(
      ...many.map((bookId, i): [Change, number] => [live(bookId, 't'), i + 1]),
      [live(book, 'none', []), 1000],
    );

    await t.load();

    expect(t.matchSources.mock.calls.map(([books]) => books.length)).toEqual([500, 1]);
  });

  it('asks with the sources a tombstone superseded and unions those of conflicting heads', async () => {
    const t = setup();
    t.state.journal = journalOf(
      [live(book, 'old'), 1], [tombstone(book), 2, [1]], [tombstone(book), 3, [2]],
      [live(other, 'x'), 4], [live(other, 'y'), 5],
    );

    const entries = await t.load();

    expect(entries).toEqual([]);
    const asked = t.matchSources.mock.calls[0][0];
    expect(asked).toContainEqual({ bookId: book, sources: [key('old')] });
    expect(asked).toContainEqual({ bookId: other, sources: expect.arrayContaining([key('x'), key('y')]) });
  });

  it('never asks about more than 16 sources of one book', async () => {
    const t = setup();
    const names = (prefix: string) => Array.from({ length: 10 }, (_, i) => source(prefix + i));
    t.state.journal = journalOf([live(book, 'x', names('x')), 1], [live(book, 'y', names('y')), 2]);

    await t.load();

    const sent = t.matchSources.mock.calls[0][0][0].sources.map(s => s.path);
    expect(sent).toEqual([...names('x'), ...names('y')].map(s => s.path).sort().slice(0, 16));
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

  it('shows local books and found files when the journal fails on the first load', async () => {
    const t = setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    t.state.journalError = new Error('journal');
    t.state.local = [localEntry(other, 'Held')];
    t.shelf.mockResolvedValue(page([foundRow('Found')]));

    expect(await t.titles()).toEqual(['Held', 'Found']);
    t.state.journalError = undefined;
    t.state.journal = journalOf([live(book, 'Cloud'), 1]);
    t.state.pending = true;
    expect(await t.titles()).toEqual(['Held', 'Cloud', 'Found']);
  });

  it('keeps the last journal part while capture is pending and refreshes the rest', async () => {
    const t = setup();
    t.state.journal = journalOf([live(book, 'Before'), 1]);
    await t.load();
    t.state.journal = emptyJournal();
    t.state.pending = true;
    t.state.local = [localEntry(other, 'New')];
    t.shelf.mockResolvedValue(page([foundRow('Found')]));

    expect(await t.titles()).toEqual(['New', 'Before', 'Found']);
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
    t.shelf.mockResolvedValue(page([foundRow('Found')]));

    expect(await t.titles()).toEqual(['Cloud', 'Found']);
    t.state.journalError = new Error('journal');
    expect(await t.titles()).toEqual(['Cloud', 'Found']);
    t.state.local = [localEntry(book, 'Imported again')];
    expect(await t.titles()).toEqual(['Imported again', 'Cloud', 'Found']);
  });

  it('shows the stored journal when capture is pending on the first load', async () => {
    const t = setup();
    t.state.journal = journalOf([live(book, 'Stored'), 1]);
    t.state.pending = true;

    expect(await t.titles()).toEqual(['Stored']);
  });

  it.each(['shelf rejects', 'shelf refuses', 'match rejects', 'match refuses'])(
    'keeps the last found part and matches when the %s, and refreshes local books', async failure => {
      const t = setup();
      vi.spyOn(console, 'error').mockImplementation(() => {});
      t.state.journal = journalOf([live(book, 'Cloud'), 1]);
      t.shelf.mockResolvedValue(page([foundRow('Found')]));
      t.matchSources.mockResolvedValue({
        ok: true, value: [{ bookId: book, presence: 'listed', rows: [key('Cloud')], objectConfirmed: false }],
      });
      const before = await t.load();
      t.shelf.mockResolvedValue(page([foundRow('Later')]));
      const refused = { ok: false as const, code: 'storage-error' as const };
      if (failure === 'shelf rejects') t.shelf.mockRejectedValue(new Error('x'));
      if (failure === 'shelf refuses') t.shelf.mockResolvedValue(refused);
      if (failure === 'match rejects') t.matchSources.mockRejectedValue(new Error('x'));
      if (failure === 'match refuses') t.matchSources.mockResolvedValue(refused);
      t.state.local = [localEntry(other, 'New')];

      const after = await t.load();

      expect(after.slice(1)).toEqual(before);
      expect(after[0].book.title).toBe('New');
    });

  it('drops found cards at once when the scope is no longer current, without matching', async () => {
    const t = setup();
    t.state.journal = journalOf([live(book, 'Cloud'), 1]);
    t.shelf.mockResolvedValue(page([foundRow('Found')]));
    await t.load();
    t.matchSources.mockClear();
    t.shelf.mockResolvedValue(page([], { scope: 'not-current' }));

    expect(await t.titles()).toEqual(['Cloud']);
    expect(t.matchSources).not.toHaveBeenCalled();
  });

  it('shows local and journal books only without a remote shelf', async () => {
    const t = setup();
    t.state.journal = journalOf([live(book, 'Cloud'), 1]);
    t.remote.mockReturnValue(undefined);

    expect(await t.titles()).toEqual(['Cloud']);
  });

  it('does not let an older load restore found cards a newer load dropped', async () => {
    const t = setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let release = () => {};
    t.shelf.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(page([foundRow('Old')])); }));
    const older = t.load();
    await vi.waitFor(() => expect(t.shelf).toHaveBeenCalled());
    t.shelf.mockResolvedValue(page([], { scope: 'not-current' }));
    await t.load();
    release();
    await older;
    t.shelf.mockRejectedValue(new Error('x'));

    expect(await t.titles()).toEqual([]);
  });

  it('rejects with the cause when the library list cannot be read', async () => {
    const cause = new Error('storage');
    const load = shelfLoader({
      list: async () => { throw cause; },
      journal: { loadObserved: async () => ({ revision: 1, journal: emptyJournal(), observed: {}, pending: false }) },
      remoteShelf: () => undefined,
    });

    await expect(load()).rejects.toBe(cause);
  });
});
