/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { ReaderSession } from './reader-session';
import { InactiveHighlightMaterializer, ReaderSessionGate } from './sync/inactive-highlights';
import { emptyState } from './model';

const id = 'a'.repeat(64);

describe('reader session lease', () => {
  it('excludes a second reader and remote projection until all saves settle', async () => {
    const gate = new ReaderSessionGate();
    const reader = ReaderSession.tryOpen(gate, id)!;
    const state = emptyState(id);
    const states = {getPersisted: vi.fn(async () => state)};
    const projection = {state, observedUpdates: {}, deferred: []};
    const journal = {applyHighlights: vi.fn(async () => projection),
      applyHighlightsForMissingState: vi.fn(async () => projection)};
    const materializer = new InactiveHighlightMaterializer(gate, states, journal);
    expect(ReaderSession.tryOpen(gate,id)).toBeNull();
    expect(await materializer.apply(id)).toEqual({status:'deferred',reason:'reader-busy'});
    const error = vi.fn();
    let finish!: () => void;
    const first = vi.fn(() => new Promise<void>(resolve => {finish = resolve;}));
    const second = vi.fn(async () => {});
    reader.enqueue(first,error);
    reader.enqueue(second,error);
    const closing = reader.close();
    expect(reader.close()).toBe(closing);
    await vi.waitFor(() => expect(first).toHaveBeenCalledOnce());
    expect(second).not.toHaveBeenCalled();
    expect(gate.tryAcquire(id)).toBeNull();
    expect(await materializer.apply(id)).toEqual({status:'deferred',reason:'reader-busy'});
    const late = vi.fn(async () => {});
    reader.enqueue(late,error);
    finish();
    await closing;
    expect(second).toHaveBeenCalledOnce();
    expect(late).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(await materializer.apply(id)).toEqual({status:'projected',projection});
    expect(journal.applyHighlights).toHaveBeenCalledWith(state);
  });

  it('continues queued saves and releases after a failed save', async () => {
    const gate = new ReaderSessionGate();
    const reader = ReaderSession.tryOpen(gate,id)!;
    const failure = new Error('write failed');
    const onError = vi.fn();
    const second = vi.fn(async () => {});
    reader.enqueue(async () => {throw failure;},onError);
    reader.enqueue(second,onError);
    await reader.close();
    expect(onError).toHaveBeenCalledWith(failure);
    expect(second).toHaveBeenCalledOnce();
    const next = ReaderSession.tryOpen(gate,id);
    expect(next).not.toBeNull();
    await next!.close();
  });

  it('does not disturb a different book or a later lease when closed twice', async () => {
    const gate = new ReaderSessionGate();
    const first = ReaderSession.tryOpen(gate,id)!;
    const other = ReaderSession.tryOpen(gate,'b'.repeat(64))!;
    await first.close();
    const next = ReaderSession.tryOpen(gate,id)!;
    await first.close();
    expect(ReaderSession.tryOpen(gate,id)).toBeNull();
    expect(ReaderSession.tryOpen(gate,'b'.repeat(64))).toBeNull();
    await next.close();
    await other.close();
  });
});
