/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { ReaderSaveFailedError, ReaderSession, type SaveStatus } from './reader-session';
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
    await expect(closing).rejects.toBeInstanceOf(ReaderSaveFailedError);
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

function sessionWith(saveState: (s: ReadingState, l: string | undefined) => Promise<void>, leases = leasePort()) {
  const f = readerPorts(emptyState(id), leases);
  f.ports.saveState.mockImplementation(saveState as never);
  return { f, leases, open: () => ReaderSession.open(new ReaderSessionGate(), id, f.ports) };
}
const snap = (n: number): ReadingState => ({ ...emptyState(id), cfi: 'c' + n });
const settle = () => new Promise<void>(r => setTimeout(r, 0));

describe('reader session retained failed save', () => {
  it('writes a note save then a commit in capture order and releases the lease only after both settle', async () => {
    const order: string[] = [];
    let finishFirst!: () => void;
    const { f, leases, open } = sessionWith(async s => {
      order.push('start ' + s.cfi);
      if (s.cfi === 'c1') await new Promise<void>(r => { finishFirst = r; });
      order.push('end ' + s.cfi);
    });
    const s = (await open())!;
    s.enqueueState(snap(1), vi.fn());
    s.enqueueState(snap(2), vi.fn());
    const closing = s.close();
    await settle();
    expect(order).toEqual(['start c1']);
    expect(leases.releaseBookLease).not.toHaveBeenCalled();
    finishFirst();
    await closing;
    expect(order).toEqual(['start c1', 'end c1', 'start c2', 'end c2']);
    expect(f.ports.saveState.mock.calls.map(c => (c[0] as ReadingState).cfi)).toEqual(['c1', 'c2']);
    expect(leases.releaseBookLease).toHaveBeenCalledOnce();
  });

  it('never writes a save enqueued after close into a later session', async () => {
    const gate = new ReaderSessionGate();
    const first = readerPorts(emptyState(id), leasePort());
    const second = readerPorts(emptyState(id), leasePort(LEASE_ID_TWO));
    const old = (await ReaderSession.open(gate, id, first.ports))!;
    await old.close();
    const next = (await ReaderSession.open(gate, id, second.ports))!;
    const late = vi.fn();
    old.enqueueState(snap(9), late);
    await settle();
    await next.close();
    expect(first.ports.saveState).not.toHaveBeenCalled();
    expect(second.ports.saveState).not.toHaveBeenCalled();
    expect(late).not.toHaveBeenCalled();
  });

  it('retains a failed snapshot, reports once, and retry persists it', async () => {
    const saved: ReadingState[] = [];
    let fail = true;
    const { open } = sessionWith(async s => { if (fail) { fail = false; throw new Error('x'); } saved.push(s); });
    const s = (await open())!;
    const statuses: SaveStatus[] = [];
    s.onSaveStatus(v => statuses.push(v));
    const onError = vi.fn();
    s.enqueueState(snap(1), onError);
    await settle();
    expect(onError).toHaveBeenCalledOnce();
    expect(s.saveStatus).toEqual({ kind: 'failed', reason: 'storage-error' });
    expect(s.retry()).toBe(true);
    await settle();
    expect(saved).toEqual([snap(1)]);
    expect(s.saveStatus).toEqual({ kind: 'saved' });
    expect(statuses.map(v => v.kind)).toEqual(['saving', 'failed', 'saving', 'saved']);
    await s.close();
  });

  it('saves in capture order with saving then saved', async () => {
    const order: string[] = [];
    const { open } = sessionWith(async s => { order.push(s.cfi as string); });
    const s = (await open())!;
    expect(s.saveStatus).toEqual({ kind: 'idle' });
    const statuses: string[] = [];
    s.onSaveStatus(v => statuses.push(v.kind));
    for (const n of [1, 2, 3]) s.enqueueState(snap(n), vi.fn());
    await settle();
    await s.close();
    expect(order).toEqual(['c1', 'c2', 'c3']);
    expect(statuses).toEqual(['saving', 'saved']);
  });

  it('retains only the newest of three failures (NFR-05)', async () => {
    let failures = 3;
    const saved: ReadingState[] = [];
    const { open } = sessionWith(async s => { if (failures-- > 0) throw new Error('x'); saved.push(s); });
    const s = (await open())!;
    for (const n of [1, 2, 3]) s.enqueueState(snap(n), vi.fn());
    await settle();
    expect(s.retry()).toBe(true);
    await settle();
    expect(saved).toEqual([snap(3)]);
    expect(s.saveStatus).toEqual({ kind: 'saved' });
    await s.close();
  });

  it('does not retry an older failure once a newer capture succeeds', async () => {
    let first = true;
    const { open } = sessionWith(async () => { if (first) { first = false; throw new Error('x'); } });
    const s = (await open())!;
    s.enqueueState(snap(1), vi.fn());
    s.enqueueState(snap(2), vi.fn());
    await settle();
    expect(s.retry()).toBe(false);
    expect(s.saveStatus).toEqual({ kind: 'saved' });
    await s.close();
  });

  it('queues retry behind an in-flight save and refuses it once closing', async () => {
    const calls: string[] = [];
    let fail = true;
    let release!: () => void;
    const { open } = sessionWith(async s => {
      calls.push(s.cfi as string);
      if (fail) { fail = false; throw new Error('x'); }
      await new Promise<void>(r => { release = r; });
    });
    const s = (await open())!;
    s.enqueueState(snap(1), vi.fn());
    await settle();
    expect(s.retry()).toBe(true);
    expect(s.retry()).toBe(true);
    await vi.waitFor(() => expect(calls).toEqual(['c1', 'c1']));
    const closing = s.close();
    expect(s.retry()).toBe(false);
    release();
    await vi.waitFor(() => expect(calls).toEqual(['c1', 'c1', 'c1']));
    release();
    await closing;
  });

  it.each([
    [{ code: 'caller-authorization-rejected' }, 'lease-rejected'],
    [{ code: 'stale-session' }, 'lease-rejected'],
    [{ code: 'invalid-request' }, 'identity-mismatch'],
    [{ code: 'runtime-unavailable' }, 'unavailable'],
    [new Error('/home/u/book.epub note: secret text'), 'storage-error'],
  ])('maps %j to %s without leaking the message', async (error, reason) => {
    const { open } = sessionWith(async () => { throw error; });
    const s = (await open())!;
    s.enqueueState(snap(1), vi.fn());
    await settle();
    expect(s.saveStatus).toEqual({ kind: 'failed', reason });
    expect(JSON.stringify(s.saveStatus)).not.toMatch(/secret|home/);
    await expect(s.close()).rejects.toMatchObject({ reason });
  });

  it('maps a state with a foreign identity and missing ports', async () => {
    const { open } = sessionWith(async () => {});
    const s = (await open())!;
    s.enqueueState({ ...emptyState('b'.repeat(64)) }, vi.fn());
    await settle();
    expect(s.saveStatus).toEqual({ kind: 'failed', reason: 'identity-mismatch' });
    await expect(s.close()).rejects.toBeInstanceOf(ReaderSaveFailedError);
    const bare = ReaderSession.tryOpen(new ReaderSessionGate(), id)!;
    bare.enqueueState(snap(1), vi.fn());
    await settle();
    expect(bare.saveStatus).toEqual({ kind: 'failed', reason: 'unavailable' });
    await expect(bare.close()).rejects.toMatchObject({ reason: 'unavailable' });
  });

  it('releases the lease after saves settle, then rejects; release failure only surfaces without a save failure', async () => {
    const log: string[] = [];
    const leases = leasePort();
    leases.releaseBookLease.mockImplementation(async () => { log.push('release'); return { released: true }; });
    const { open } = sessionWith(async () => { log.push('save'); throw new Error('x'); }, leases);
    const s = (await open())!;
    s.enqueueState(snap(1), vi.fn());
    await expect(s.close()).rejects.toBeInstanceOf(ReaderSaveFailedError);
    expect(log).toEqual(['save', 'release']);

    const bad = leasePort();
    bad.releaseBookLease.mockRejectedValue(new Error('release failed'));
    const ok = sessionWith(async () => {}, bad);
    const a = (await ok.open())!;
    await expect(a.close()).rejects.toThrow('release failed');
    const failing = sessionWith(async () => { throw new Error('x'); }, bad);
    const b = (await failing.open())!;
    b.enqueueState(snap(1), vi.fn());
    await expect(b.close()).rejects.toBeInstanceOf(ReaderSaveFailedError);
  });

  it('resolves close without failure and never notifies after close starts', async () => {
    let release!: () => void;
    const { open } = sessionWith(() => new Promise<void>(r => { release = r; }));
    const s = (await open())!;
    const listener = vi.fn();
    s.onSaveStatus(listener);
    s.enqueueState(snap(1), vi.fn());
    const closing = s.close();
    listener.mockClear();
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    release();
    await closing;
    expect(listener).not.toHaveBeenCalled();
  });

  it('keeps one replaceable listener per session that unsubscribes', async () => {
    const { open } = sessionWith(async () => {});
    const a = (await open())!;
    const first = vi.fn();
    const second = vi.fn();
    a.onSaveStatus(first);
    const off = a.onSaveStatus(second);
    a.enqueueState(snap(1), vi.fn());
    await settle();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalled();
    off();
    second.mockClear();
    a.enqueueState(snap(2), vi.fn());
    await settle();
    expect(second).not.toHaveBeenCalled();
    await a.close();
  });

  it('never delivers a late settle of a closed session to another session listener', async () => {
    let release!: () => void;
    const gateA = sessionWith(() => new Promise<void>(r => { release = r; }));
    const a = (await gateA.open())!;
    a.enqueueState(snap(1), vi.fn());
    const closing = a.close();
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const b = (await sessionWith(async () => {}).open())!;
    const listenerB = vi.fn();
    b.onSaveStatus(listenerB);
    release();
    await closing;
    expect(listenerB).not.toHaveBeenCalled();
    await b.close();
  });
});

describe('lending an open book', () => {
  const mark = (n: number, note = '') => ({ id: 'h' + n, cfi: 'c' + n, section: 0, chapter: '', offset: n, text: 't', note, createdAt: '' });
  const reading = (...highlights: ReturnType<typeof mark>[]): ReadingState => ({ ...emptyState(id), highlights });

  async function openReader(initial: ReadingState) {
    const gate = new ReaderSessionGate();
    const store = readerPorts(initial);
    const session = (await ReaderSession.open(gate, id, store.ports))!;
    return { gate, store, session };
  }

  it('hands the book over after pending saves, then takes it back', async () => {
    const { gate, store, session } = await openReader(reading());
    session.enqueueState(reading(mark(1)), vi.fn());
    const received = vi.fn();
    const lent = await session.lend(async () => {
      expect(store.committed.highlights).toEqual([mark(1)]);
      const mutation = await gate.acquire(id, 'mutation');
      if (mutation.kind !== 'acquired') throw new Error('still held');
      store.committed = reading(mark(1), mark(2));
      await mutation.lease.release();
    }, received);
    expect(lent).toBe(true);
    expect(received).toHaveBeenCalledExactlyOnceWith({ before: [mark(1)], after: [mark(1), mark(2)] });
    expect(gate.currentMode(id)).toBe('reader');
    await session.close();
    expect(gate.currentMode(id)).toBeNull();
  });

  it('never lets a snapshot captured before the arrival undo it', async () => {
    const { store, session } = await openReader(reading(mark(1)));
    const lent = session.lend(async () => {
      session.enqueueState({ ...reading(mark(1), mark(9)), cfi: 'later' }, vi.fn());
      store.committed = reading(mark(1, 'theirs'), mark(2));
    }, vi.fn());
    await lent;
    await session.close();
    expect(store.committed).toMatchObject({ cfi: 'later', highlights: [mark(1, 'theirs'), mark(9), mark(2)] });
  });

  it('saves a removal made after the arrival', async () => {
    const { store, session } = await openReader(reading());
    await session.lend(async () => { store.committed = reading(mark(1)); }, vi.fn());
    session.enqueueState(reading(), vi.fn());
    await session.close();
    expect(store.committed.highlights).toEqual([]);
  });

  it('takes the book back and shows what arrived when the work fails', async () => {
    const { gate, session } = await openReader(reading());
    await expect(session.lend(async () => { throw new Error('release'); }, vi.fn())).rejects.toThrow('release');
    expect(gate.currentMode(id)).toBe('reader');
    await session.close();
  });

  it('keeps an unsaved position instead of lending the book', async () => {
    const { store, session } = await openReader(reading());
    store.ports.saveState.mockRejectedValueOnce(new Error('disk'));
    session.enqueueState(reading(mark(1)), vi.fn());
    const work = vi.fn(async () => {});
    expect(await session.lend(work, vi.fn())).toBe(false);
    expect(work).not.toHaveBeenCalled();
    await expect(session.close()).rejects.toBeInstanceOf(ReaderSaveFailedError);
  });

  it('saves nothing over a state it could not read back', async () => {
    const { store, session } = await openReader(reading());
    await session.lend(async () => {
      store.committed = reading(mark(1));
      store.ports.readState.mockRejectedValueOnce(new Error('disk'));
    }, vi.fn());
    session.enqueueState(reading(), vi.fn());
    await expect(session.close()).rejects.toBeInstanceOf(ReaderSaveFailedError);
    expect(store.committed.highlights).toEqual([mark(1)]);
  });

  it('asks for the lease again with the next save when it could not take it back', async () => {
    const { gate, store, session } = await openReader(reading());
    let other: (() => void) | null = null;
    await session.lend(async () => { other = gate.tryAcquire(id, 'mutation'); }, vi.fn());
    other!();
    session.enqueueState(reading(mark(1)), vi.fn());
    await session.close();
    expect(store.committed.highlights).toEqual([mark(1)]);
    expect(gate.currentMode(id)).toBeNull();
  });
});
