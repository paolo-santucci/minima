/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import type { BookMetadata } from '../model';
import type { BookConflictSelection } from './book-conflict';
import type { BookProjection } from './book-materialization';
import { ReaderSessionGate } from './inactive-highlights';
import { LocalBookConflictResolver } from './local-book-conflict';

const id = 'a'.repeat(64);
const local: BookMetadata = {id,title:'Local',author:'Author',filename:'book.epub'};
const next = {...local,title:'Chosen'};
const selection: BookConflictSelection = {bookId:id,revision:7,headIds:['local','remote'],selectedId:'remote'};
const update: BookProjection = {kind:'update',book:next,observedOperation:'resolved'};

function fixture(books: BookMetadata[] = [local]) {
  const gate = new ReaderSessionGate();
  const catalog = {list:vi.fn(async () => books)};
  const journal = {resolveBookConflict:vi.fn(async (_selection:BookConflictSelection,_book:BookMetadata): Promise<BookProjection | null> => update)};
  return {gate,catalog,journal,resolver:new LocalBookConflictResolver(gate,catalog,journal)};
}

describe('local book conflict resolution coordination', () => {
  it('passes the reviewed selection and current native metadata to the atomic repository', async () => {
    const f = fixture();
    expect(await f.resolver.resolve(selection)).toEqual({status:'resolved',book:next});
    expect(f.journal.resolveBookConflict).toHaveBeenCalledWith(selection,local);
    expect(f.catalog.list).toHaveBeenCalledTimes(1);
  });

  it('defers absent native metadata without invoking the mutation', async () => {
    const f = fixture([]);
    expect(await f.resolver.resolve(selection)).toEqual({status:'deferred',reason:'not-local'});
    expect(f.journal.resolveBookConflict).not.toHaveBeenCalled();
  });

  it('defers an active reader before reading storage', async () => {
    const f = fixture();
    const release = f.gate.tryAcquire(id);
    expect(release).not.toBeNull();
    expect(await f.resolver.resolve(selection)).toEqual({status:'deferred',reason:'book-busy'});
    expect(f.catalog.list).not.toHaveBeenCalled();
    release?.();
  });

  it('retains the lease throughout the atomic call and releases after contention', async () => {
    const f = fixture();
    let finish!: (value:BookProjection | null) => void;
    f.journal.resolveBookConflict.mockImplementationOnce(() => new Promise(resolve => {finish=resolve;}));
    const pending = f.resolver.resolve(selection);
    await vi.waitFor(() => expect(f.journal.resolveBookConflict).toHaveBeenCalled());
    expect(f.gate.tryAcquire(id)).toBeNull();
    expect(await f.resolver.resolve(selection)).toEqual({status:'deferred',reason:'book-busy'});
    finish(null);
    expect(await pending).toEqual({status:'deferred',reason:'review-required'});
    const release = f.gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();
  });

  it('propagates a storage failure and releases the lease', async () => {
    const f = fixture();
    f.catalog.list.mockRejectedValueOnce(new Error('disk unavailable'));
    await expect(f.resolver.resolve(selection)).rejects.toThrow('disk unavailable');
    expect(f.journal.resolveBookConflict).not.toHaveBeenCalled();
    const release = f.gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();
  });

  it('releases the lease when the atomic call fails', async () => {
    const f = fixture();
    f.journal.resolveBookConflict.mockRejectedValueOnce(new Error('transaction failed'));
    await expect(f.resolver.resolve(selection)).rejects.toThrow('transaction failed');
    const release = f.gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();
  });

  it('rejects invalid publication identity before storage access', async () => {
    const f = fixture();
    await expect(f.resolver.resolve({...selection,bookId:'invalid'})).rejects.toThrow('Invalid publication identity');
    expect(f.catalog.list).not.toHaveBeenCalled();
  });
});
