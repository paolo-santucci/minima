/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import type { BookMetadata } from '../model';
import type { BookConflictSelection } from './book-conflict';
import { ReaderSessionGate } from './inactive-highlights';
import { RemoteBookConflictResolver } from './remote-book-conflict';

const id = 'a'.repeat(64);
const local: BookMetadata = {id,title:'Local',author:'Author',filename:'book.epub'};
const selection: BookConflictSelection = {bookId:id,revision:7,headIds:['live','delete'],selectedId:'live'};

function fixture(books: BookMetadata[] = [], legacyIds: string[] = []) {
  const gate = new ReaderSessionGate();
  const native = {list:vi.fn(async () => books)};
  const legacy = {ids:vi.fn(async () => legacyIds)};
  const journal = {resolveRemoteBookConflict:vi.fn(async (_selection:BookConflictSelection) => true)};
  return {gate,native,legacy,journal,resolver:new RemoteBookConflictResolver(gate,native,legacy,journal)};
}

describe('remote-only book conflict coordination', () => {
  it('passes the unchanged review only after checking both local catalogs', async () => {
    const f = fixture([{...local,id:'b'.repeat(64)}],['c'.repeat(64)]);
    expect(await f.resolver.resolve(selection)).toEqual({status:'resolved'});
    expect(f.native.list).toHaveBeenCalledTimes(1);
    expect(f.legacy.ids).toHaveBeenCalledTimes(1);
    expect(f.journal.resolveRemoteBookConflict).toHaveBeenCalledWith(selection);
    expect(f.journal.resolveRemoteBookConflict).toHaveBeenCalledTimes(1);
  });

  it('defers a canonical or possible legacy copy without invoking the mutation', async () => {
    for (const f of [fixture([local]),fixture([],[id])]) {
      expect(await f.resolver.resolve(selection)).toEqual({status:'deferred',reason:'local-copy'});
      expect(f.journal.resolveRemoteBookConflict).not.toHaveBeenCalled();
    }
  });

  it('defers an active reader before reading either catalog', async () => {
    const f = fixture();
    const release = f.gate.tryAcquire(id);
    expect(release).not.toBeNull();
    try {
      expect(await f.resolver.resolve(selection)).toEqual({status:'deferred',reason:'book-busy'});
      expect(f.native.list).not.toHaveBeenCalled();
      expect(f.legacy.ids).not.toHaveBeenCalled();
      expect(f.journal.resolveRemoteBookConflict).not.toHaveBeenCalled();
    } finally { release?.(); }
  });

  it('retains the lease through the journal call and never retries a rejected review', async () => {
    const f = fixture();
    let finish!: (value:boolean) => void;
    f.journal.resolveRemoteBookConflict.mockImplementationOnce(() => new Promise(resolve => {finish=resolve;}));
    const pending = f.resolver.resolve(selection);
    await vi.waitFor(() => expect(f.journal.resolveRemoteBookConflict).toHaveBeenCalled());
    expect(f.gate.tryAcquire(id)).toBeNull();
    expect(await f.resolver.resolve(selection)).toEqual({status:'deferred',reason:'book-busy'});
    finish(false);
    expect(await pending).toEqual({status:'deferred',reason:'review-required'});
    expect(f.journal.resolveRemoteBookConflict).toHaveBeenCalledTimes(1);
    const release = f.gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();
  });

  it('fails closed on either catalog error and releases the lease', async () => {
    for (const source of ['native','legacy'] as const) {
      const f = fixture();
      if (source === 'native') f.native.list.mockRejectedValueOnce(new Error('unavailable'));
      else f.legacy.ids.mockRejectedValueOnce(new Error('unavailable'));
      await expect(f.resolver.resolve(selection)).rejects.toThrow('unavailable');
      expect(f.journal.resolveRemoteBookConflict).not.toHaveBeenCalled();
      const release = f.gate.tryAcquire(id);
      expect(release).not.toBeNull();
      release?.();
    }
  });

  it('releases the lease after journal failure or success', async () => {
    const f = fixture();
    f.journal.resolveRemoteBookConflict.mockRejectedValueOnce(new Error('transaction failed'));
    await expect(f.resolver.resolve(selection)).rejects.toThrow('transaction failed');
    expect(await f.resolver.resolve(selection)).toEqual({status:'resolved'});
    const release = f.gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();
  });

  it('rejects invalid publication identity before storage access', async () => {
    const f = fixture();
    await expect(f.resolver.resolve({...selection,bookId:'invalid'})).rejects.toThrow('Invalid publication identity');
    expect(f.native.list).not.toHaveBeenCalled();
    expect(f.legacy.ids).not.toHaveBeenCalled();
  });
});
