/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { emptyState, type ReadingState } from '../model';
import { ReadingStateService, type MigratableStateRepository } from '../state-repository';
import { InactiveHighlightMaterializer, ReaderSessionGate } from './inactive-highlights';

const id = 'a'.repeat(64);
const old = {...emptyState(id), cfi:'legacy-position'};
const canonical = {...old,cfi:'native-position'};
const projection = {state:canonical,observedUpdates:{},deferred:[]};
function fixture(legacy?: ReadingState, native?: ReadingState) {
  const browser = {get:vi.fn(async () => legacy),save:vi.fn(async () => {})};
  const sqlite: MigratableStateRepository = {
    get:vi.fn(async () => native),save:vi.fn(async () => {}),
    importIfMissing:vi.fn(async () => canonical),
  };
  const journal = {
    applyHighlights:vi.fn(async (_state:ReadingState) => projection),
    applyHighlightsForMissingState:vi.fn(async (_id:string) => projection),
  };
  const gate = new ReaderSessionGate();
  const states = new ReadingStateService(browser,sqlite);
  return {browser,sqlite,journal,gate,states,materializer:new InactiveHighlightMaterializer(gate,states,journal)};
}
describe('inactive highlight materialization', () => {
  it('uses the canonical migrated row, never the missing-row path for legacy data', async () => {
    const f = fixture(old);
    expect(await f.materializer.apply(id)).toEqual({status:'projected',projection});
    expect(f.sqlite.importIfMissing).toHaveBeenCalledWith(old);
    expect(f.journal.applyHighlights).toHaveBeenCalledWith(canonical);
    expect(f.journal.applyHighlightsForMissingState).not.toHaveBeenCalled();
  });
  it('uses absence CAS only when neither repository has a row', async () => {
    const f = fixture();
    await f.materializer.apply(id);
    expect(f.browser.get).toHaveBeenCalledWith(id);
    expect(f.sqlite.importIfMissing).not.toHaveBeenCalled();
    expect(f.journal.applyHighlightsForMissingState).toHaveBeenCalledWith(id);
    expect(f.journal.applyHighlights).not.toHaveBeenCalled();
    expect(await f.states.get(id)).toEqual(emptyState(id));
  });
  it('uses the native row without consulting stale legacy data', async () => {
    const f = fixture(old,canonical);
    await f.materializer.apply(id);
    expect(f.browser.get).not.toHaveBeenCalled();
    expect(f.journal.applyHighlights).toHaveBeenCalledWith(canonical);
  });
  it('defers before touching storage while a reader holds a lease', async () => {
    const f = fixture();
    const release = f.gate.tryAcquire(id)!;
    expect(await f.materializer.apply(id)).toEqual({status:'deferred',reason:'reader-busy'});
    expect(f.sqlite.get).not.toHaveBeenCalled();
    release();
    expect((await f.materializer.apply(id)).status).toBe('projected');
  });
  it('holds the lease across asynchronous migration and application, per book', async () => {
    const f = fixture(old);
    let finish!: (value:ReadingState) => void;
    f.sqlite.importIfMissing = vi.fn(() => new Promise<ReadingState>(resolve => {finish=resolve;}));
    const applying = f.materializer.apply(id);
    await vi.waitFor(() => expect(f.sqlite.importIfMissing).toHaveBeenCalled());
    expect(f.gate.tryAcquire(id)).toBeNull();
    expect(await f.materializer.apply(id)).toEqual({status:'deferred',reason:'reader-busy'});
    const other = f.gate.tryAcquire('b'.repeat(64));
    expect(other).not.toBeNull();
    other?.();
    finish(canonical);
    await applying;
    const release = f.gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();
  });
  it('releases after migration failures and does not apply or fall back', async () => {
    const f = fixture(old);
    f.sqlite.importIfMissing = vi.fn(async () => {throw new Error('disk error');});
    await expect(f.materializer.apply(id)).rejects.toThrow('disk error');
    expect(f.journal.applyHighlights).not.toHaveBeenCalled();
    expect(f.journal.applyHighlightsForMissingState).not.toHaveBeenCalled();
    const release = f.gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();
  });
  it('returns contention without retrying stale state and releases its lease', async () => {
    const f = fixture(old,canonical);
    const applyHighlights = vi.fn(async () => null);
    const materializer = new InactiveHighlightMaterializer(f.gate,f.states,
      {...f.journal,applyHighlights});
    expect(await materializer.apply(id)).toEqual({status:'deferred',reason:'storage-contention'});
    expect(applyHighlights).toHaveBeenCalledTimes(1);
    const release = f.gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();
  });
  it('does not let a stale double release unlock a newer lease', () => {
    const gate = new ReaderSessionGate();
    const first = gate.tryAcquire(id)!;
    first();
    const second = gate.tryAcquire(id)!;
    first();
    expect(gate.tryAcquire(id)).toBeNull();
    second();
  });

  it('releases the JS gate when native admission defers, rejects or fails to release', async () => {
    const gate = new ReaderSessionGate();
    const deferred = {
      acquireBookLease: vi.fn(async () => ({kind:'deferred' as const, reason:'contention' as const})),
      releaseBookLease: vi.fn(async () => ({released:true})),
    };
    expect(await gate.acquire(id,'mutation',deferred)).toEqual({
      kind:'deferred', reason:'contention',
    });
    const deferredRelease = gate.tryAcquire(id);
    expect(deferredRelease).not.toBeNull();
    deferredRelease?.();

    const failing = {
      acquireBookLease: vi.fn(async () => { throw new Error('registry failed'); }),
      releaseBookLease: vi.fn(async () => ({released:true})),
    };
    await expect(gate.acquire(id,'reader',failing)).rejects.toThrow('registry failed');
    const release = gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();

    const LEASE_ID = '11111111-1111-4111-8111-111111111111';
    const failingRelease = {
      acquireBookLease: vi.fn(async () => ({kind:'acquired' as const, leaseId:LEASE_ID})),
      releaseBookLease: vi.fn(async () => { throw new Error('release failed'); }),
    };
    const acquired = await gate.acquire(id,'reader',failingRelease);
    expect(acquired.kind).toBe('acquired');
    if (acquired.kind !== 'acquired') throw new Error('expected acquired lease');
    expect(gate.readerLeaseId(id)).toBe(LEASE_ID);
    await expect(acquired.lease.release()).rejects.toThrow('release failed');
    expect(gate.readerLeaseId(id)).toBeUndefined();
    expect(gate.tryAcquire(id)).not.toBeNull();
  });

  it('maps reader ownership to reader-busy before mutation contention', async () => {
    const gate = new ReaderSessionGate();
    const LEASE_ID = '11111111-1111-4111-8111-111111111111';
    const leases = {
      acquireBookLease: vi.fn(async () => ({kind:'acquired' as const, leaseId:LEASE_ID})),
      releaseBookLease: vi.fn(async () => ({released:true})),
    };
    const reader = await gate.acquire(id,'reader',leases);
    expect(reader.kind).toBe('acquired');
    expect(await gate.acquire(id,'mutation',leases)).toEqual({
      kind:'deferred', reason:'reader-busy',
    });
    expect(leases.acquireBookLease).toHaveBeenCalledTimes(1);
    if (reader.kind !== 'acquired') throw new Error('expected reader lease');
    await reader.lease.release();

    const other = 'b'.repeat(64);
    const mutation = await gate.acquire(other,'mutation',leases);
    expect(mutation.kind).toBe('acquired');
    expect(await gate.acquire(other,'mutation',leases)).toEqual({
      kind:'deferred', reason:'contention',
    });
    expect(await gate.acquire(other,'reader',leases)).toEqual({
      kind:'deferred', reason:'contention',
    });
    if (mutation.kind !== 'acquired') throw new Error('expected mutation lease');
    await mutation.lease.release();
  });

  it('acquires and releases the native mutation lease around inactive materialization', async () => {
    const LEASE_ID = '11111111-1111-4111-8111-111111111111';
    const leases = {
      acquireBookLease: vi.fn(async () => ({kind:'acquired' as const, leaseId:LEASE_ID})),
      releaseBookLease: vi.fn(async () => ({released:true})),
    };
    const f = fixture(old,canonical);
    const materializer = new InactiveHighlightMaterializer(f.gate,f.states,f.journal,leases);
    const readerRelease = f.gate.tryAcquire(id)!;
    expect(await materializer.apply(id)).toEqual({status:'deferred',reason:'reader-busy'});
    expect(leases.acquireBookLease).not.toHaveBeenCalled();
    expect(f.sqlite.get).not.toHaveBeenCalled();
    readerRelease();

    const mutationRelease = f.gate.tryAcquire(id,'mutation')!;
    expect(await materializer.apply(id)).toEqual({status:'deferred',reason:'storage-contention'});
    expect(leases.acquireBookLease).not.toHaveBeenCalled();
    expect(f.sqlite.get).not.toHaveBeenCalled();
    mutationRelease();

    expect(await materializer.apply(id)).toEqual({status:'projected',projection});
    expect(leases.acquireBookLease).toHaveBeenCalledWith({bookId:id,mode:'mutation'});
    expect(leases.releaseBookLease).toHaveBeenCalledWith({bookId:id,leaseId:LEASE_ID});
    const release = f.gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();
  });

  it('maps native mutation deferrals and releases both leases on failure', async () => {
    const LEASE_ID = '11111111-1111-4111-8111-111111111111';
    const leases = {
      acquireBookLease: vi.fn(async (): Promise<{kind:'acquired';leaseId:string}|{kind:'deferred';reason:'reader-busy'|'contention'}> =>
        ({kind:'deferred',reason:'reader-busy'})),
      releaseBookLease: vi.fn(async () => ({released:true})),
    };
    const f = fixture(old);
    const materializer = new InactiveHighlightMaterializer(f.gate,f.states,f.journal,leases);
    expect(await materializer.apply(id)).toEqual({status:'deferred',reason:'reader-busy'});
    expect(f.sqlite.get).not.toHaveBeenCalled();
    const free = f.gate.tryAcquire(id);
    expect(free).not.toBeNull();
    free?.();

    leases.acquireBookLease.mockResolvedValueOnce({kind:'acquired',leaseId:LEASE_ID});
    f.sqlite.importIfMissing = vi.fn(async () => { throw new Error('disk error'); });
    await expect(materializer.apply(id)).rejects.toThrow('disk error');
    expect(leases.releaseBookLease).toHaveBeenCalledWith({bookId:id,leaseId:LEASE_ID});
    const release = f.gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();
  });
});
