// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it, vi } from 'vitest';
import {
  BookActions, bookMenuRows,
  type BookActionPorts, type BookMenuRow, type ClearPlan, type FinishedWriter, type HighlightClearer,
} from './book-actions';
import type { BookMarks, ReadingMark } from './reading-marks';
import type { BookAccessReply } from './sync/inactive-highlights';

const bookId = 'a'.repeat(64);
const at = '2026-12-19T10:00:00.000Z';
const plan: ClearPlan = { bookId, highlights: 3, notes: 1 };

function marks(mark: ReadingMark, annotated: boolean): BookMarks {
  return { mark, annotated, finishedBasis: [] };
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
    expect(bookMenuRows({ marks: marks(mark, annotated), lifecycle })).toEqual(rows);
  });
});

function harness() {
  const release = vi.fn(async () => {});
  const acquire = vi.fn<(id: string) => Promise<BookAccessReply>>(
    async () => ({ kind: 'acquired', lease: { leaseId: 'lease-1', release } }));
  const setFinished = vi.fn<FinishedWriter['setFinished']>(async () => 'applied');
  const clearPlan = vi.fn<HighlightClearer['plan']>(async () => plan);
  const apply = vi.fn<HighlightClearer['apply']>(async () => 'applied');
  const ports: BookActionPorts = {
    acquire, finished: { setFinished }, clearer: { plan: clearPlan, apply }, now: () => at,
  };
  return { actions: new BookActions(ports), release, acquire, setFinished, clearPlan, apply };
}
type Harness = ReturnType<typeof harness>;

const leased = [
  { name: 'markFinished', run: (h: Harness) => h.actions.markFinished(bookId), writer: (h: Harness) => h.setFinished,
    args: [bookId, true, null, at] },
  { name: 'markUnfinished', run: (h: Harness) => h.actions.markUnfinished(bookId, ['op-1', 'op-2']),
    writer: (h: Harness) => h.setFinished, args: [bookId, false, ['op-1', 'op-2'], at] },
  { name: 'confirmClear', run: (h: Harness) => h.actions.confirmClear(plan), writer: (h: Harness) => h.apply,
    args: [plan, 'lease-1'] },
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
    writer(h).mockResolvedValue('stale');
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
