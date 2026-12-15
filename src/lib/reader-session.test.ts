/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { ReaderSession } from './reader-session';
import { InactiveHighlightMaterializer, ReaderSessionGate } from './sync/inactive-highlights';
import { emptyState, type ReadingState } from './model';

const id = 'a'.repeat(64);
const LEASE_ID = '11111111-1111-4111-8111-111111111111';
const LEASE_ID_TWO = '22222222-2222-4222-8222-222222222222';

function leasePort(leaseId = LEASE_ID) {
  return {
    acquireBookLease: vi.fn<(_input: unknown) => Promise<
      {kind:'acquired';leaseId:string}|{kind:'deferred';reason:'reader-busy'|'contention'}
    >>(async () => ({kind:'acquired', leaseId})),
    releaseBookLease: vi.fn(async () => ({released:true})),
  };
}

function readerPorts(initial: ReadingState, leases = leasePort()) {
  let committed = initial;
  const reads: string[] = [];
  const ports = {
    leases,
    readState: vi.fn(async (_id: string) => { reads.push('state'); return committed; }),
    readBook: vi.fn(async (_id: string) => { reads.push('book'); return new ArrayBuffer(1); }),
    saveState: vi.fn(async (state: ReadingState) => { committed = state; }),
  };
  return {
    ports,
    reads,
    get committed() { return committed; },
    set committed(value: ReadingState) { committed = value; },
  };
}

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

  it('acquires the JS gate and native reader lease before canonical reads', async () => {
    const gate = new ReaderSessionGate();
    const order: string[] = [];
    const leases = {
      acquireBookLease: vi.fn(async (_input: unknown) => {
        order.push('acquire');
        return {kind:'acquired' as const, leaseId:LEASE_ID};
      }),
      releaseBookLease: vi.fn(async (_input: unknown) => {
        order.push('release');
        return {released:true};
      }),
    };
    const committed = {...emptyState(id), cfi:'committed'};
    const ports = {
      leases,
      readState: vi.fn(async () => { order.push('read-state'); return committed; }),
      readBook: vi.fn(async () => { order.push('read-book'); return new ArrayBuffer(1); }),
      saveState: vi.fn(async () => {}),
    };
    const session = await ReaderSession.open(gate,id,ports);
    expect(session).not.toBeNull();
    expect(order).toEqual(['acquire']);
    expect(leases.acquireBookLease).toHaveBeenCalledWith({bookId:id,mode:'reader'});
    expect(gate.tryAcquire(id)).toBeNull();
    expect(await session!.readState()).toEqual(committed);
    expect(await session!.readBook()).toBeInstanceOf(ArrayBuffer);
    expect(order).toEqual(['acquire','read-state','read-book']);
    await session!.close();
    expect(order).toEqual(['acquire','read-state','read-book','release']);
    expect(leases.releaseBookLease).toHaveBeenCalledWith({bookId:id,leaseId:LEASE_ID});
    const release = gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();
  });

  it('waits for successful and rejected saves before releasing both leases', async () => {
    const gate = new ReaderSessionGate();
    const leases = leasePort();
    const f = readerPorts(emptyState(id),leases);
    const session = await ReaderSession.open(gate,id,f.ports);
    expect(session).not.toBeNull();
    const onError = vi.fn();
    let finish!: () => void;
    f.ports.saveState
      .mockImplementationOnce(async state => {
        await new Promise<void>(resolve => { finish = resolve; });
        f.committed = state;
      })
      .mockRejectedValueOnce(new Error('save failed'));
    const first = {...f.committed, cfi:'first'};
    const second = {...f.committed, cfi:'second'};
    session!.enqueueState(first,onError);
    session!.enqueueState(second,onError);
    const closing = session!.close();
    expect(session!.close()).toBe(closing);
    const late = vi.fn();
    session!.enqueueState({...f.committed, cfi:'late'},late);
    await vi.waitFor(() => expect(f.ports.saveState).toHaveBeenCalledTimes(1));
    expect(f.ports.saveState).toHaveBeenCalledWith(first,LEASE_ID);
    expect(leases.releaseBookLease).not.toHaveBeenCalled();
    expect(await gate.acquire(id,'mutation',leasePort())).toEqual({
      kind:'deferred', reason:'reader-busy',
    });
    finish();
    await closing;
    expect(f.ports.saveState).toHaveBeenCalledTimes(2);
    expect(f.ports.saveState).toHaveBeenLastCalledWith(second,LEASE_ID);
    expect(onError).toHaveBeenCalledWith(expect.any(Error));
    expect(late).not.toHaveBeenCalled();
    expect(leases.releaseBookLease).toHaveBeenCalledTimes(1);
    expect(leases.releaseBookLease).toHaveBeenCalledWith({bookId:id,leaseId:LEASE_ID});
    const release = gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();
  });

  it('reopens after a mutation with a fresh lease and committed state', async () => {
    const gate = new ReaderSessionGate();
    const firstLeases = leasePort(LEASE_ID);
    const f = readerPorts(emptyState(id),firstLeases);
    const first = await ReaderSession.open(gate,id,f.ports);
    expect(await first!.readState()).toEqual(emptyState(id));
    await first!.close();
    const mutationLeases = leasePort(LEASE_ID_TWO);
    const mutation = await gate.acquire(id,'mutation',mutationLeases);
    expect(mutation.kind).toBe('acquired');
    if (mutation.kind !== 'acquired') throw new Error('expected mutation lease');
    const committed = {...emptyState(id), cfi:'projected-position', wordsPerMinute:310};
    f.committed = committed;
    await mutation.lease.release();

    const secondLeases = leasePort('33333333-3333-4333-8333-333333333333');
    const reopened = await ReaderSession.open(gate,id,{...f.ports,leases:secondLeases});
    expect(reopened).not.toBeNull();
    expect(await reopened!.readState()).toEqual(committed);
    expect(secondLeases.acquireBookLease).toHaveBeenCalledWith({bookId:id,mode:'reader'});
    expect(f.ports.readState).toHaveBeenCalledTimes(2);
    await reopened!.close();
    expect(secondLeases.releaseBookLease).toHaveBeenCalledWith({
      bookId:id,leaseId:'33333333-3333-4333-8333-333333333333',
    });
  });

  it('cleans up both leases on acquisition and read failures without leaking', async () => {
    const gate = new ReaderSessionGate();
    const rejecting = leasePort();
    rejecting.acquireBookLease.mockRejectedValueOnce(new Error('registry failed'));
    const f = readerPorts(emptyState(id),rejecting);
    await expect(ReaderSession.open(gate,id,f.ports)).rejects.toThrow('registry failed');
    const free = gate.tryAcquire(id);
    expect(free).not.toBeNull();
    free?.();

    const deferred = leasePort();
    deferred.acquireBookLease.mockResolvedValueOnce({kind:'deferred',reason:'contention'});
    expect(await ReaderSession.open(gate,id,{...f.ports,leases:deferred})).toBeNull();
    const freeAfterDeferred = gate.tryAcquire(id);
    expect(freeAfterDeferred).not.toBeNull();
    freeAfterDeferred?.();

    const leases = leasePort();
    const failingRead = readerPorts(emptyState(id),leases);
    failingRead.ports.readState.mockRejectedValueOnce(new Error('read failed'));
    const session = await ReaderSession.open(gate,id,failingRead.ports);
    await expect(session!.readState()).rejects.toThrow('read failed');
    expect(leases.releaseBookLease).toHaveBeenCalledWith({bookId:id,leaseId:LEASE_ID});
    const freeAfterRead = gate.tryAcquire(id);
    expect(freeAfterRead).not.toBeNull();
    freeAfterRead?.();
    await expect(session!.readState()).rejects.toThrow('closed');
  });
});
