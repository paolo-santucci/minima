// SPDX-License-Identifier: MPL-2.0
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi, type Mock } from 'vitest';
import {
  BookActions, bookActionModel, bookMenuRows,
  type BookActionPorts, type BookActionsModel,
  type BookMenuRow, type ClearPlan, type FinishedWriter, type HighlightClearer, type MetadataEditor,
} from './book-actions';
import type { LibraryBook } from './library-view';
import type { BookMarks, ReadingMark } from './reading-marks';
import type { ShelfEntry } from './shelf';
import type { BookAccessReply } from './sync/inactive-highlights';

const bookId = 'a'.repeat(64);
const at = '2026-12-19T10:00:00.000Z';
const plan: ClearPlan = { bookId, highlights: 3, notes: 1 };

function marks(mark: ReadingMark, annotated: boolean): BookMarks {
  return { mark, highlights: annotated ? 3 : 0, notes: annotated ? 1 : 0, finishedBasis: [] };
}

describe('bookMenuRows', () => {
  const unfinished: ReadingMark = { kind: 'progress', fraction: 0.4 };
  const finished: ReadingMark = { kind: 'finished' };
  const both = { evict: true, remove: true };
  it.each<[ReadingMark, boolean, { evict: boolean; remove: boolean } | null, BookMenuRow[]]>([
    [{ kind: 'none' }, false, null, ['finish']],
    [unfinished, false, null, ['finish']],
    [finished, false, null, ['unfinish']],
    [unfinished, true, null, ['finish', 'divider', 'clear']],
    [finished, true, null, ['unfinish', 'divider', 'clear']],
    [unfinished, false, both, ['finish', 'evict', 'divider', 'remove']],
    [finished, false, both, ['unfinish', 'evict', 'divider', 'remove']],
    [unfinished, true, both, ['finish', 'evict', 'divider', 'clear', 'remove']],
    [finished, true, both, ['unfinish', 'evict', 'divider', 'clear', 'remove']],
    [unfinished, false, { evict: true, remove: false }, ['finish', 'evict']],
    [unfinished, false, { evict: false, remove: true }, ['finish', 'divider', 'remove']],
    [finished, true, { evict: true, remove: false }, ['unfinish', 'evict', 'divider', 'clear']],
  ])('mark %o, annotated %s, lifecycle %o gives %o', (mark, annotated, lifecycle, rows) => {
    expect(bookMenuRows({ onDevice: false, marks: marks(mark, annotated), lifecycle })).toEqual(rows);
    expect(bookMenuRows({ onDevice: true, marks: marks(mark, annotated), lifecycle })).toEqual(['export', ...rows]);
  });
});

describe('the edit row', () => {
  const none = marks({ kind: 'none' }, false);
  it('follows Export on a book that is on this device', () => {
    expect(bookMenuRows({ onDevice: true, editable: true, marks: none, lifecycle: null })).toEqual(['export', 'edit', 'finish']);
  });

  it('is left out for a book that is not here', () => {
    expect(bookMenuRows({ onDevice: false, editable: true, marks: none, lifecycle: null })).toEqual(['finish']);
  });
});

describe('the merge row', () => {
  const none = marks({ kind: 'none' }, false);
  const lifecycle = { evict: true, remove: true };
  it('follows the finished mark on a copy that is on this device', () => {
    expect(bookMenuRows({ onDevice: true, marks: none, lifecycle, copies: 1 }))
      .toEqual(['export', 'finish', 'merge', 'evict', 'divider', 'remove']);
  });

  it('is left out without other copies, and on a copy that is not here to take the highlights', () => {
    expect(bookMenuRows({ onDevice: true, marks: none, lifecycle, copies: 0 })).not.toContain('merge');
    expect(bookMenuRows({ onDevice: false, marks: none, lifecycle, copies: 1 })).not.toContain('merge');
  });
});

function harness() {
  const release = vi.fn(async () => {});
  const acquire = vi.fn<(id: string) => Promise<BookAccessReply>>(
    async () => ({ kind: 'acquired', lease: { leaseId: 'lease-1', release } }));
  const setFinished = vi.fn<FinishedWriter['setFinished']>(async () => 'applied');
  const clearPlan = vi.fn<HighlightClearer['plan']>(async () => plan);
  const apply = vi.fn<HighlightClearer['apply']>(async () => 'applied');
  const edit = vi.fn<MetadataEditor['edit']>(async () => 'applied');
  const ports: BookActionPorts = {
    acquire, finished: { setFinished }, clearer: { plan: clearPlan, apply }, editor: { edit }, now: () => at,
  };
  return { actions: new BookActions(ports), release, acquire, setFinished, clearPlan, apply, edit };
}
type Harness = ReturnType<typeof harness>;

const leased = [
  { name: 'markFinished', run: (h: Harness) => h.actions.markFinished(bookId), writer: (h: Harness) => h.setFinished,
    args: [bookId, true, null, at] },
  { name: 'markUnfinished', run: (h: Harness) => h.actions.markUnfinished(bookId, ['op-1', 'op-2']),
    writer: (h: Harness) => h.setFinished, args: [bookId, false, ['op-1', 'op-2'], at] },
  { name: 'confirmClear', run: (h: Harness) => h.actions.confirmClear(plan), writer: (h: Harness) => h.apply,
    args: [plan, 'lease-1'] },
  { name: 'editMetadata', run: (h: Harness) => h.actions.editMetadata(bookId, { series: 'Saga' }), writer: (h: Harness) => h.edit,
    args: [bookId, { series: 'Saga' }, 'lease-1'] },
];

describe.each(leased)('BookActions.$name', ({ run, writer, args }) => {
  it('takes the lease, writes, then releases exactly once', async () => {
    const h = harness();
    await expect(run(h)).resolves.toEqual({ kind: 'done' });
    expect(h.acquire).toHaveBeenCalledExactlyOnceWith(bookId);
    expect(writer(h)).toHaveBeenCalledExactlyOnceWith(...args);
    expect(h.release).toHaveBeenCalledOnce();
    expect(writer(h).mock.invocationCallOrder[0]).toBeLessThan(h.release.mock.invocationCallOrder[0]);
  });

  it.each(['reader-busy', 'contention'] as const)('is busy on %s and writes nothing', async reason => {
    const h = harness();
    h.acquire.mockResolvedValue({ kind: 'deferred', reason });
    await expect(run(h)).resolves.toEqual({ kind: 'failed', reason: 'busy' });
    expect(writer(h)).not.toHaveBeenCalled();
    expect(h.release).not.toHaveBeenCalled();
  });

  it('reports a stale write as changed and releases once', async () => {
    const h = harness();
    (writer(h) as Mock).mockResolvedValue('stale');
    await expect(run(h)).resolves.toEqual({ kind: 'failed', reason: 'changed' });
    expect(h.release).toHaveBeenCalledOnce();
  });

  it('reports a thrown write as storage without retrying or leaking the message', async () => {
    const h = harness();
    writer(h).mockRejectedValue(new Error('/secret/path'));
    await expect(run(h)).resolves.toStrictEqual({ kind: 'failed', reason: 'storage' });
    expect(writer(h)).toHaveBeenCalledOnce();
    expect(h.release).toHaveBeenCalledOnce();
  });

  it('reports a thrown acquire as storage and writes nothing', async () => {
    const h = harness();
    h.acquire.mockRejectedValue(new Error('ipc'));
    await expect(run(h)).resolves.toEqual({ kind: 'failed', reason: 'storage' });
    expect(writer(h)).not.toHaveBeenCalled();
  });

  it('keeps the committed outcome when the release fails', async () => {
    const h = harness();
    h.release.mockRejectedValue(new Error('ipc'));
    await expect(run(h)).resolves.toEqual({ kind: 'done' });
  });
});

describe('BookActions.finishFromReader', () => {
  it('marks finished without taking a lease', async () => {
    const h = harness();
    await expect(h.actions.finishFromReader(bookId)).resolves.toEqual({ kind: 'done' });
    expect(h.setFinished).toHaveBeenCalledExactlyOnceWith(bookId, true, null, at);
    expect(h.acquire).not.toHaveBeenCalled();
  });

  it('is done when the book is already finished', async () => {
    const h = harness();
    h.setFinished.mockResolvedValue('unchanged');
    await expect(h.actions.finishFromReader(bookId)).resolves.toEqual({ kind: 'done' });
  });

  it('reports a thrown write as storage', async () => {
    const h = harness();
    h.setFinished.mockRejectedValue(new Error('disk'));
    await expect(h.actions.finishFromReader(bookId)).resolves.toEqual({ kind: 'failed', reason: 'storage' });
  });
});

describe('BookActions.planClear', () => {
  it('returns the plan without taking a lease', async () => {
    const h = harness();
    await expect(h.actions.planClear(bookId)).resolves.toBe(plan);
    expect(h.clearPlan).toHaveBeenCalledExactlyOnceWith(bookId);
    expect(h.acquire).not.toHaveBeenCalled();
  });

  it('returns null when there is nothing to clear', async () => {
    const h = harness();
    h.clearPlan.mockResolvedValue(null);
    await expect(h.actions.planClear(bookId)).resolves.toBeNull();
  });
});

const shelfBook = (fields: Partial<LibraryBook> = {}): LibraryBook => ({
  id: bookId,
  title: 'Emma',
  titleSort: 'Emma',
  authors: [{ name: 'Jane Austen', sort: 'Jane Austen' }],
  published: null,
  series: null,
  seriesIndex: null,
  ...fields,
});

function shelfEntry(origin: 'local' | 'journal', fields: Partial<LibraryBook> = {}): ShelfEntry {
  const book = shelfBook(fields);
  if (origin === 'journal') return { origin, key: book.id, bookId: book.id, book };
  return {
    origin,
    key: book.id,
    bookId: book.id,
    book,
    entry: {
      id: book.id,
      title: book.title,
      author: book.authors[0]?.name ?? '',
      filename: 'emma.epub',
      titleSort: null,
      authors: null,
      published: null,
      series: null,
      seriesIndex: null,
      language: null,
    },
  };
}

interface ModelCase {
  name: string;
  origin: 'local' | 'journal';
  mark: ReadingMark | undefined;
  annotated: boolean;
  lifecycle: { evict: boolean; remove: boolean } | null | undefined;
  state: BookActionsModel['state'];
  rows: BookMenuRow[];
}

describe('bookActionModel', () => {
  const cases: ModelCase[] = [
    {
      name: 'local annotated unfinished with a remote copy',
      origin: 'local',
      mark: { kind: 'progress', fraction: 0.4 },
      annotated: true,
      lifecycle: { evict: true, remove: true },
      state: 'on-device',
      rows: ['export', 'finish', 'evict', 'divider', 'clear', 'remove'],
    },
    {
      name: 'local unannotated unfinished with a remote copy',
      origin: 'local',
      mark: { kind: 'progress', fraction: 0.4 },
      annotated: false,
      lifecycle: { evict: true, remove: true },
      state: 'on-device',
      rows: ['export', 'finish', 'evict', 'divider', 'remove'],
    },
    {
      name: 'local annotated finished with a remote copy',
      origin: 'local',
      mark: { kind: 'finished' },
      annotated: true,
      lifecycle: { evict: true, remove: true },
      state: 'on-device',
      rows: ['export', 'unfinish', 'evict', 'divider', 'clear', 'remove'],
    },
    {
      name: 'local-only annotated (no remote copy, no eviction)',
      origin: 'local',
      mark: { kind: 'none' },
      annotated: true,
      lifecycle: { evict: false, remove: true },
      state: 'on-device',
      rows: ['export', 'finish', 'divider', 'clear', 'remove'],
    },
    {
      name: 'local-only finished unannotated',
      origin: 'local',
      mark: { kind: 'finished' },
      annotated: false,
      lifecycle: { evict: false, remove: true },
      state: 'on-device',
      rows: ['export', 'unfinish', 'divider', 'remove'],
    },
    {
      name: 'local annotated with removal unavailable still divides before clear',
      origin: 'local',
      mark: { kind: 'progress', fraction: 0.2 },
      annotated: true,
      lifecycle: { evict: false, remove: false },
      state: 'on-device',
      rows: ['export', 'finish', 'divider', 'clear'],
    },
    {
      name: 'cloud unfinished unannotated includes removal',
      origin: 'journal',
      mark: { kind: 'progress', fraction: 0.5 },
      annotated: false,
      lifecycle: { evict: false, remove: true },
      state: 'not-on-device',
      rows: ['finish', 'divider', 'remove'],
    },
    {
      name: 'cloud finished annotated includes mark, clear and removal',
      origin: 'journal',
      mark: { kind: 'finished' },
      annotated: true,
      lifecycle: { evict: false, remove: true },
      state: 'not-on-device',
      rows: ['unfinish', 'divider', 'clear', 'remove'],
    },
    {
      name: 'cloud never emits eviction even if lifecycle facts grant it',
      origin: 'journal',
      mark: { kind: 'none' },
      annotated: false,
      lifecycle: { evict: true, remove: true },
      state: 'not-on-device',
      rows: ['finish', 'divider', 'remove'],
    },
    {
      name: 'preview local annotated offers mark and clear only',
      origin: 'local',
      mark: { kind: 'progress', fraction: 0.4 },
      annotated: true,
      lifecycle: null,
      state: 'on-device',
      rows: ['export', 'finish', 'divider', 'clear'],
    },
    {
      name: 'preview local finished unannotated offers unfinish only',
      origin: 'local',
      mark: { kind: 'finished' },
      annotated: false,
      lifecycle: null,
      state: 'on-device',
      rows: ['export', 'unfinish'],
    },
  ];

  it.each(cases)('$name', ({ origin, mark, annotated, lifecycle, state, rows }) => {
    const model = bookActionModel({
      entry: shelfEntry(origin),
      marks: mark === undefined ? undefined : marks(mark, annotated),
      lifecycle,
    });
    expect(model).toMatchObject({ state, rows });
    expect(model.annotations).toEqual(annotated ? { highlights: 3, notes: 1 } : { highlights: 0, notes: 0 });
    expect(model.rows.every(row => typeof row === 'string')).toBe(true);
  });

  it('takes the header title, author and state from the shelf entry', () => {
    const local = shelfEntry('local', {
      title: 'Middlemarch',
      authors: [{ name: 'George Eliot', sort: 'Eliot' }],
    });
    const cloud = shelfEntry('journal', {
      title: 'Persuasion',
      authors: [{ name: 'Jane Austen', sort: 'Austen' }],
    });
    expect(bookActionModel({ entry: local, marks: undefined, lifecycle: null })).toEqual({
      title: 'Middlemarch',
      author: 'George Eliot',
      state: 'on-device',
      annotations: { highlights: 0, notes: 0 },
      copies: 0,
      rows: ['export', 'finish'],
    });
    expect(bookActionModel({ entry: cloud, marks: undefined, lifecycle: { evict: false, remove: true } })).toEqual({
      title: 'Persuasion',
      author: 'Jane Austen',
      state: 'not-on-device',
      annotations: { highlights: 0, notes: 0 },
      copies: 0,
      rows: ['finish', 'divider', 'remove'],
    });
  });

  it('uses an empty author when the shelf entry has no author', () => {
    const model = bookActionModel({
      entry: shelfEntry('journal', { authors: [] }),
      marks: undefined,
      lifecycle: null,
    });
    expect(model.author).toBe('');
  });

  it('offers Export… first, and only for a book on this device', () => {
    expect(bookActionModel({ entry: shelfEntry('local') }).rows[0]).toBe('export');
    expect(bookActionModel({ entry: shelfEntry('journal') }).rows).not.toContain('export');
  });

  it('does not invent a finished mark or annotations when marks are missing', () => {
    for (const missing of [undefined, null] as const) {
      const model = bookActionModel({
        entry: shelfEntry('local'),
        marks: missing,
        lifecycle: { evict: true, remove: true },
      });
      expect(model.rows).toEqual(['export', 'finish', 'evict', 'divider', 'remove']);
      expect(model.rows).not.toContain('unfinish');
      expect(model.rows).not.toContain('clear');
    }
  });

  it('builds synchronously with no I/O and does not modify its inputs', () => {
    const entry = shelfEntry('journal');
    const bookMarks = marks({ kind: 'finished' }, true);
    const lifecycle = { evict: false, remove: true };
    Object.freeze(entry.book.authors);
    Object.freeze(entry.book);
    Object.freeze(entry);
    Object.freeze(bookMarks);
    Object.freeze(lifecycle);
    const fetchSpy = vi.fn();
    const invoke = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    try {
      const model = bookActionModel({ entry, marks: bookMarks, lifecycle });
      expect(model).not.toBeInstanceOf(Promise);
      expect(model.rows).toEqual(['unfinish', 'divider', 'clear', 'remove']);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('imports no runtime platform or storage module', () => {
    const source = readFileSync(new URL('./book-actions.ts', import.meta.url), 'utf8');
    const imports = source.match(/^import .*;$/gm) ?? [];
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.every(line => line.startsWith('import type '))).toBe(true);
    expect(source).not.toMatch(/\b(?:fetch|invoke|localStorage|indexedDB|readFile)\s*\(/);
  });
});
