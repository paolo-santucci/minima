/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { SyncEngine, MemoryJournalRepository, type JournalProvider, type RemoteSnapshot } from './engine';
import { appendChange, emptyJournal, encodeJournal, decodeJournal, type Journal } from './journal';
const op = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const journal = (n: number) => appendChange(emptyJournal(),{kind:'book',bookId:String(n).repeat(64),value:{title:'Book '+n,author:'Author',filename:'a.epub'}},op(n),[]);
class Remote implements JournalProvider {
  snapshot: RemoteSnapshot | null = null;
  private counter = 0;
  set(j: Journal) { this.snapshot = {content:encodeJournal(j),revision:String(++this.counter)}; }
  async read() { return this.snapshot && {...this.snapshot}; }
  async compareAndSwap(expected: string | null, content: string) {
    if ((this.snapshot?.revision ?? null) !== expected) return false;
    this.set(decodeJournal(content));
    return true;
  }
}
describe('sync engine', () => {
  it('converges two offline libraries and avoids redundant writes', async () => {
    const remote = new Remote();
    const a = new MemoryJournalRepository(journal(1));
    const b = new MemoryJournalRepository(journal(2));
    await new SyncEngine(a,remote).synchronize();
    await new SyncEngine(b,remote).synchronize();
    expect((await new SyncEngine(a,remote).synchronize()).uploaded).toBe(false);
    expect(await a.load()).toEqual(await b.load());
    expect((await a.load()).operations).toHaveLength(2);
  });
  it('re-reads and merges after a concurrent remote write', async () => {
    const remote = new Remote();
    const local = new MemoryJournalRepository(journal(1));
    const original = remote.compareAndSwap.bind(remote);
    vi.spyOn(remote,'compareAndSwap').mockImplementationOnce(async (revision,content) => {
      remote.set(journal(2));
      return original(revision,content);
    });
    expect(await new SyncEngine(local,remote).synchronize()).toEqual({attempts:2,uploaded:true,operationCount:2});
    expect(decodeJournal(remote.snapshot!.content).operations).toHaveLength(2);
  });
  it('does not discard local or fetched changes on failure', async () => {
    const remote = new Remote();
    remote.set(journal(2));
    const local = new MemoryJournalRepository(journal(1));
    vi.spyOn(remote,'compareAndSwap').mockRejectedValue(new Error('offline'));
    await expect(new SyncEngine(local,remote).synchronize()).rejects.toThrow('offline');
    expect((await local.load()).operations).toHaveLength(2);
  });
  it('rejects malformed remote content without changing the local journal', async () => {
    const remote = new Remote();
    remote.snapshot = {content:'{"version":99}',revision:'1'};
    const local = new MemoryJournalRepository(journal(1));
    await expect(new SyncEngine(local,remote).synchronize()).rejects.toThrow();
    expect(await local.load()).toEqual(journal(1));
  });
  it('bounds contention retries', async () => {
    const remote = new Remote();
    const local = new MemoryJournalRepository(journal(1));
    vi.spyOn(remote,'compareAndSwap').mockResolvedValue(false);
    await expect(new SyncEngine(local,remote,2).synchronize()).rejects.toThrow('retry limit');
    expect(await local.load()).toEqual(journal(1));
    expect(remote.compareAndSwap).toHaveBeenCalledTimes(2);
  });
});

describe('publication preparation', () => {
  it('does not publish the journal when preparing immutable bytes fails', async () => {
    const remote = new Remote();
    const local = new MemoryJournalRepository(journal(1));
    const write = vi.spyOn(remote,'compareAndSwap');
    const publications = {beforePublish:vi.fn(async () => { throw new Error('Publication missing'); })};
    await expect(new SyncEngine(local,remote,4,publications).synchronize()).rejects.toThrow('Publication missing');
    expect(write).not.toHaveBeenCalled();
    expect(await local.load()).toEqual(journal(1));
  });
  it('prepares publications before conditional journal publication', async () => {
    const remote = new Remote();
    const local = new MemoryJournalRepository(journal(1));
    const write = vi.spyOn(remote,'compareAndSwap');
    const publications = {beforePublish:vi.fn(async () => { expect(write).not.toHaveBeenCalled(); })};
    await new SyncEngine(local,remote,4,publications).synchronize();
    expect(publications.beforePublish).toHaveBeenCalledWith(emptyJournal(),journal(1));
    expect(write).toHaveBeenCalledTimes(1);
  });
});
