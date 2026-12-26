// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it, vi } from 'vitest';
import { MergeCopies, type MergeCopiesPorts } from './merge-copies';
import { emptyState, type Highlight, type ReadingState } from './model';
import type { CopyAnnotations } from './sync/copy-annotations';

const highlight = (id: string, over: Partial<Highlight> = {}): Highlight =>
  ({ id, cfi: 'cfi-' + id, section: 0, chapter: '', offset: 0, text: id, note: '', createdAt: '2026-01-01', ...over });
const nothing: CopyAnnotations = { highlights: [], conflicted: false, position: null, finished: false };

function harness(copies: Record<string, Partial<CopyAnnotations>>, kept: Partial<ReadingState> = {}) {
  const log: string[] = [];
  const stored: { state: ReadingState } = { state: { ...emptyState('kept'), ...kept } };
  const failing = { save: false };
  const ports = {
    capture: vi.fn(async () => { log.push('capture'); return true; }),
    annotations: vi.fn(async (id: string) => ({ ...nothing, ...copies[id] })),
    open: vi.fn<MergeCopiesPorts['open']>(async () => {
      let next: ReadingState | undefined;
      return {
        readState: async () => stored.state,
        readBook: async () => new ArrayBuffer(1),
        enqueueState: state => { next = state; },
        close: async () => {
          log.push('close');
          if (!next) return;
          if (failing.save) throw new Error('disk full');
          stored.state = next;
          log.push('saved');
        },
      };
    }),
    place: vi.fn<MergeCopiesPorts['place']>(async (_bytes, highlights) => [...highlights]),
    finish: vi.fn<MergeCopiesPorts['finish']>(async () => ({ kind: 'done' })),
    remove: vi.fn(async (id: string) => { log.push('remove ' + id); return true; }),
  };
  const merge = () => new MergeCopies(ports).merge('kept', Object.keys(copies));
  return { ports, stored, log, failing, merge };
}

describe('MergeCopies', () => {
  it('stores the highlights of every copy before any copy is removed', async () => {
    const { merge, stored, log } = harness({ b: { highlights: [highlight('2')] }, c: { highlights: [highlight('3')] } }, { highlights: [highlight('1')] });
    expect(await merge()).toEqual({ kind: 'merged' });
    expect(stored.state.highlights.map(({ id }) => id)).toEqual(['1', '2', '3']);
    expect(log).toEqual(['capture', 'close', 'saved', 'capture', 'remove b', 'remove c']);
  });

  it('stores a highlight where it was placed', async () => {
    const { merge, ports, stored } = harness({ b: { highlights: [highlight('1')] } });
    ports.place.mockResolvedValue([highlight('1', { cfi: 'moved' })]);
    await merge();
    expect(stored.state.highlights).toEqual([highlight('1', { cfi: 'moved' })]);
  });

  it('adds nothing twice: not a highlight moved before, nor the same passage marked in both', async () => {
    const { merge, stored, log } = harness(
      { b: { highlights: [highlight('1'), highlight('2', { cfi: 'same' })] } },
      { highlights: [highlight('1', { note: 'edited since' }), highlight('9', { cfi: 'same' })] });
    expect(await merge()).toEqual({ kind: 'merged' });
    expect(stored.state.highlights.map(({ id }) => id)).toEqual(['1', '9']);
    expect(stored.state.highlights[0].note).toBe('edited since');
    expect(log).toEqual(['capture', 'close', 'capture', 'remove b']);
  });

  it('keeps both when the same passage has different notes', async () => {
    const { merge, stored } = harness({ b: { highlights: [highlight('2', { cfi: 'same', note: 'mine' })] } }, { highlights: [highlight('1', { cfi: 'same' })] });
    await merge();
    expect(stored.state.highlights).toHaveLength(2);
  });

  it('takes the position of the other copy only when the kept one has none', async () => {
    const position = { cfi: 'there', fraction: 0.4 };
    const unread = harness({ b: { position } });
    await unread.merge();
    expect(unread.stored.state).toMatchObject({ cfi: 'there', fraction: 0.4 });
    const read = harness({ b: { position } }, { cfi: 'here', fraction: 0.1 });
    await read.merge();
    expect(read.stored.state).toMatchObject({ cfi: 'here', fraction: 0.1 });
    expect(read.ports.place).not.toHaveBeenCalled();
  });

  it('marks the kept copy finished when another one was', async () => {
    const { merge, ports } = harness({ b: { finished: true } });
    await merge();
    expect(ports.finish).toHaveBeenCalledWith('kept');
  });

  it('changes nothing when a passage is not in the kept copy', async () => {
    const { merge, ports, log } = harness({ b: { highlights: [highlight('1'), highlight('2')] } });
    ports.place.mockResolvedValue([highlight('1'), null]);
    expect(await merge()).toEqual({ kind: 'refused', reason: 'unplaced', count: 1 });
    expect(log).toEqual(['capture', 'close']);
  });

  it.each<[string, string, (h: ReturnType<typeof harness>) => void]>([
    ['edits are still staged', 'busy', h => h.ports.capture.mockResolvedValue(false)],
    ['the kept copy is in use', 'busy', h => h.ports.open.mockResolvedValue(null)],
    ['a highlight has two versions', 'conflict', h => h.ports.annotations.mockResolvedValue({ ...nothing, conflicted: true })],
    ['the highlights cannot be stored', 'storage', h => { h.failing.save = true; }],
    ['the kept copy cannot be opened', 'storage', h => h.ports.place.mockRejectedValue(new Error('damaged'))],
  ])('removes no copy when %s', async (_name, reason, arrange) => {
    const h = harness({ b: { highlights: [highlight('1')] } });
    arrange(h);
    expect(await h.merge()).toEqual({ kind: 'refused', reason });
    expect(h.ports.remove).not.toHaveBeenCalled();
    expect(h.stored.state.highlights).toEqual([]);
  });

  it.each<[string, (h: ReturnType<typeof harness>) => void]>([
    ['refused', h => h.ports.remove.mockResolvedValue(false)],
    ['held back by a new edit', h => h.ports.capture.mockResolvedValueOnce(true).mockResolvedValueOnce(false)],
    ['rejected', h => h.ports.remove.mockRejectedValue(new Error('locked'))],
  ])('says so when a removal is %s, and a second merge completes it', async (_name, arrange) => {
    const h = harness({ b: { highlights: [highlight('1')] } });
    arrange(h);
    expect(await h.merge()).toEqual({ kind: 'not-removed' });
    h.ports.remove.mockResolvedValue(true);
    expect(await h.merge()).toEqual({ kind: 'merged' });
    expect(h.stored.state.highlights).toHaveLength(1);
  });
});
