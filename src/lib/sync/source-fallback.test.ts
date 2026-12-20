/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import type { CycleControl } from './engine';
import { appendChange, emptyJournal, encodeJournal, type Journal } from './journal';
import { MAX_SOURCE_COPIES_PER_SYNC, PublicationTransfer } from './publications';
import type { DiscoveryReport, SourcePresence } from './remote-library';
import { runSourceFallback } from './source-fallback';
import type { PublicationPolicy } from './source-presence';

const bookId = (n: number) => n.toString(16).padStart(64, '0');
const operationId = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const complete: DiscoveryReport = { status: 'complete', added: 0, changed: 0, removed: 0, pendingExtraction: 0 };
const control: CycleControl = { checkpoint: () => {} };

function journalOf(count: number, sourced = true): Journal {
  let journal = emptyJournal();
  // Appended in descending order so that the id ordering is the fallback's own.
  for (let n = count; n >= 1; n--) {
    journal = appendChange(journal, { kind: 'book', bookId: bookId(n), value: { title: 'Book', author: 'Author',
      filename: 'book.epub', sources: sourced ? [{ path: 'b' + n + '.epub', revision: 'r', size: 1 }] : [] } },
    operationId(n), []);
  }
  return journal;
}
function setup(count: number, options: { sourced?: boolean; held?: boolean; presence?: SourcePresence; confirmed?: boolean } = {}) {
  const journal = journalOf(count, options.sourced);
  const policy = {
    classify: vi.fn<PublicationPolicy['classify']>(async books => new Map(books.map(({ bookId }) =>
      [bookId, { bookId, presence: options.presence ?? 'absent', rows: [], objectConfirmed: options.confirmed ?? false }]))),
    held: vi.fn<PublicationPolicy['held']>(async () =>
      new Set(options.held === false ? [] : Array.from({ length: count }, (_, i) => bookId(i + 1)))),
    confirm: vi.fn<PublicationPolicy['confirm']>(async () => {}),
  };
  // The real allowance of one synchronization; only the transfer itself is faked.
  const allowance = new PublicationTransfer({ read: vi.fn() }, { read: vi.fn(), create: vi.fn() });
  const transfer = {
    ensureRemote: vi.fn<PublicationTransfer['ensureRemote']>(async () => {}),
    admitCopy: (id: string) => allowance.admitCopy(id),
  };
  const ports = { journal: vi.fn(async () => journal), policy, transfer };
  return { journal, ports, policy, transfer };
}
const uploadedIds = (transfer: ReturnType<typeof setup>['transfer']) => transfer.ensureRemote.mock.calls.map(([id]) => id);

describe('source fallback', () => {
  it('uploads and confirms the first 50 candidates by id', async () => {
    const { journal, ports, policy, transfer } = setup(51);
    const before = encodeJournal(journal);
    expect(MAX_SOURCE_COPIES_PER_SYNC).toBe(50);
    await expect(runSourceFallback(ports, complete, control, true)).resolves.toEqual({ uploaded: 50, failed: 0, remaining: 1 });
    expect(uploadedIds(transfer)).toEqual(Array.from({ length: 50 }, (_, i) => bookId(i + 1)));
    expect(policy.confirm).toHaveBeenCalledTimes(50);
    expect(policy.classify).toHaveBeenCalledTimes(1);
    expect(encodeJournal(journal)).toBe(before);
  });
  it('uploads only what the publication of the same synchronization left of the bound', async () => {
    const { ports, transfer } = setup(3);
    for (let n = 100; n < 149; n++) transfer.admitCopy(bookId(n));
    await expect(runSourceFallback(ports, complete, control, true)).resolves.toEqual({ uploaded: 1, failed: 0, remaining: 2 });
    expect(uploadedIds(transfer)).toEqual([bookId(1)]);
  });
  it('counts a failed upload, leaves it unconfirmed and continues', async () => {
    const { ports, policy, transfer } = setup(3);
    transfer.ensureRemote.mockImplementation(async id => { if (id === bookId(2)) throw new Error('offline'); });
    await expect(runSourceFallback(ports, complete, control, true)).resolves.toEqual({ uploaded: 2, failed: 1, remaining: 0 });
    expect(policy.confirm.mock.calls).toEqual([[bookId(1)], [bookId(3)]]);
  });
  it('counts an unrecorded confirmation as failed', async () => {
    const { ports, policy } = setup(2);
    policy.confirm.mockRejectedValueOnce(new Error('storage-error'));
    await expect(runSourceFallback(ports, complete, control, true)).resolves.toEqual({ uploaded: 1, failed: 1, remaining: 0 });
  });
  it.each([
    ['not held', { held: false }],
    ['without sources', { sourced: false }],
    ['listed', { presence: 'listed' as const }],
    ['unknown', { presence: 'unknown' as const }],
    ['already confirmed', { confirmed: true }],
  ])('ignores a book that is %s', async (_name, options) => {
    const { ports, transfer } = setup(1, options);
    await expect(runSourceFallback(ports, complete, control, true)).resolves.toEqual({ uploaded: 0, failed: 0, remaining: 0 });
    expect(transfer.ensureRemote).not.toHaveBeenCalled();
  });
  it('ignores a removed book', async () => {
    const { journal, ports, transfer } = setup(1);
    ports.journal.mockResolvedValue(appendChange(journal, { kind: 'book', bookId: bookId(1), value: null }, operationId(2), [operationId(1)]));
    await runSourceFallback(ports, complete, control, true);
    expect(transfer.ensureRemote).not.toHaveBeenCalled();
  });
  it.each([null, { ...complete, status: 'partial' as const }, { ...complete, status: 'bound-reached' as const }])(
    'skips without a complete listing (%o)', async listing => {
      const { ports, transfer } = setup(1);
      await expect(runSourceFallback(ports, listing, control, true)).resolves
        .toEqual({ uploaded: 0, failed: 0, remaining: 0, skipped: 'listing-incomplete' });
      expect(ports.journal).not.toHaveBeenCalled();
      expect(transfer.ensureRemote).not.toHaveBeenCalled();
    });
  it('skips when the publish was not reconciled', async () => {
    const { ports, transfer } = setup(1);
    await expect(runSourceFallback(ports, complete, control, false)).resolves
      .toEqual({ uploaded: 0, failed: 0, remaining: 0, skipped: 'not-reconciled' });
    expect(transfer.ensureRemote).not.toHaveBeenCalled();
  });
  it('stops on cancellation raised inside a transfer and reports what is left', async () => {
    const { ports, policy, transfer } = setup(3);
    let cancelled = false;
    const cancelling: CycleControl = { checkpoint: () => { if (cancelled) throw new Error('cancelled'); } };
    transfer.ensureRemote.mockImplementation(async (id, inner) => {
      if (id === bookId(2)) cancelled = true;
      inner?.checkpoint();
    });
    await expect(runSourceFallback(ports, complete, cancelling, true)).resolves
      .toEqual({ uploaded: 1, failed: 0, remaining: 2, skipped: 'cancelled' });
    expect(transfer.ensureRemote).toHaveBeenCalledTimes(2);
    expect(policy.confirm).toHaveBeenCalledTimes(1);
  });
  it('propagates a failure to read the books it decides on', async () => {
    const { ports, policy, transfer } = setup(1);
    policy.held.mockRejectedValue(new Error('storage'));
    await expect(runSourceFallback(ports, complete, control, true)).rejects.toThrow('storage');
    expect(transfer.ensureRemote).not.toHaveBeenCalled();
  });
});
