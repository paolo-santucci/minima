/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { SyncEngine, MemoryJournalRepository, JournalContentionError, type CycleControl, type JournalProvider, type PreparationOutcome, type RemoteSnapshot } from './engine';
import { appendChange, emptyJournal, encodeJournal, decodeJournal, heads, type Journal } from './journal';
import { PersistentJournalRepository, type HighlightClearRequest, type PendingSnapshot, type SyncStorage } from './persistent';
import { finishedOf } from '../reading-marks';
import { emptyState, type Highlight, type ReadingState } from '../model';
const op = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const journal = (n: number) => appendChange(emptyJournal(),{kind:'book',bookId:String(n).repeat(64),value:{title:'Book '+n,author:'Author',filename:'a.epub'}},op(n),[]);
class Remote implements JournalProvider {
  snapshot: RemoteSnapshot | null = null;
  private counter = 0;
  set(j: Journal) { this.snapshot = {content:encodeJournal(j),revision:String(++this.counter)}; }
  async read() { return this.snapshot && {...this.snapshot}; }
  async readLegacy() { return null; }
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

describe('preparation outcome', () => {
  it('reports the verified scope returned by preparation', async () => {
    const remote = new Remote();
    const local = new MemoryJournalRepository(journal(1));
    const publications = {beforePublish:async (): Promise<PreparationOutcome> => ({verifiedObjects:2,scope:'new-references-only'})};
    const result = await new SyncEngine(local,remote,4,publications).synchronize();
    expect(result.preparation).toEqual({verifiedObjects:2,scope:'new-references-only'});
  });
  it('carries an explicit vacuous zero-object outcome when preparation reports it', async () => {
    const remote = new Remote();
    const local = new MemoryJournalRepository(journal(1));
    const publications = {beforePublish:async (): Promise<PreparationOutcome> => ({verifiedObjects:0,scope:'new-references-only'})};
    const result = await new SyncEngine(local,remote,4,publications).synchronize();
    expect(result.preparation).toEqual({verifiedObjects:0,scope:'new-references-only'});
  });
  it('omits preparation when preparation reports no explicit evidence', async () => {
    const remote = new Remote();
    const local = new MemoryJournalRepository(journal(1));
    const publications = {beforePublish:async (): Promise<void> => {}};
    const result = await new SyncEngine(local,remote,4,publications).synchronize();
    expect(Object.hasOwn(result,'preparation')).toBe(false);
  });
  it('omits preparation when no preparation evidence was produced', async () => {
    const remote = new Remote();
    const local = new MemoryJournalRepository(journal(1));
    const result = await new SyncEngine(local,remote).synchronize();
    expect(Object.hasOwn(result,'preparation')).toBe(false);
  });
});

// Throws a caller-owned sentinel once `limit` checkpoints have been reached, so a
// test can stop the engine right before any stage and prove that the next stage
// never starts. The sentinel is private to the caller; the engine only propagates it.
const sentinel = new Error('foreground cancelled');
class StopAfter implements CycleControl {
  private calls = 0;
  constructor(private readonly limit: number) {}
  checkpoint(): void { if (++this.calls >= this.limit) throw sentinel; }
}

describe('cooperative control', () => {
  const diverged = () => {
    const remote = new Remote();
    remote.set(journal(2));
    return { remote, local:new MemoryJournalRepository(journal(1)) };
  };

  it('stops before the first provider read', async () => {
    const { remote, local } = diverged();
    const read = vi.spyOn(remote,'read');
    await expect(new SyncEngine(local,remote).synchronize(new StopAfter(1))).rejects.toBe(sentinel);
    expect(read).not.toHaveBeenCalled();
  });
  it('stops before the local merge when cancelled after the read', async () => {
    const { remote, local } = diverged();
    const merge = vi.spyOn(local,'merge');
    await expect(new SyncEngine(local,remote).synchronize(new StopAfter(2))).rejects.toBe(sentinel);
    expect(merge).not.toHaveBeenCalled();
  });
  it('stops before the conditional write when cancelled after the merge', async () => {
    const { remote, local } = diverged();
    const write = vi.spyOn(remote,'compareAndSwap');
    await expect(new SyncEngine(local,remote).synchronize(new StopAfter(3))).rejects.toBe(sentinel);
    expect(write).not.toHaveBeenCalled();
  });
  it('starts no next stage before a retry read', async () => {
    const { remote, local } = diverged();
    const read = vi.spyOn(remote,'read');
    const write = vi.spyOn(remote,'compareAndSwap').mockResolvedValue(false);
    await expect(new SyncEngine(local,remote).synchronize(new StopAfter(5))).rejects.toBe(sentinel);
    expect(read).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
  });
  it('passes the same control to preparation and stops before the conditional write', async () => {
    const { remote, local } = diverged();
    const write = vi.spyOn(remote,'compareAndSwap');
    const control = new StopAfter(4);
    const beforePublish = vi.fn(async (_remote: Journal, _merged: Journal, received?: CycleControl): Promise<void> => { expect(received).toBe(control); });
    await expect(new SyncEngine(local,remote,4,{beforePublish}).synchronize(control)).rejects.toBe(sentinel);
    expect(beforePublish).toHaveBeenCalledTimes(1);
    expect(write).not.toHaveBeenCalled();
  });
});

describe('retry reconciliation', () => {
  it('reconciles a committed write whose reply was lost without an unconditional replay', async () => {
    const remote = new Remote();
    remote.set(journal(2));
    const local = new MemoryJournalRepository(journal(1));
    const conditional = remote.compareAndSwap.bind(remote);
    let first = true;
    const write = vi.spyOn(remote,'compareAndSwap').mockImplementation(async (revision, content) => {
      const committed = await conditional(revision, content);
      if (first) { first = false; return false; } // The write landed; only the reply was lost.
      return committed;
    });
    const read = vi.spyOn(remote,'read');
    const result = await new SyncEngine(local,remote).synchronize();
    expect(result).toEqual({attempts:2,uploaded:false,operationCount:2});
    expect(read).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenNthCalledWith(1,'1',expect.any(String));
    const ids = decodeJournal(remote.snapshot!.content).operations.map(operation => operation.id).sort();
    expect(ids).toEqual([op(1),op(2)].sort());
  });
  it('reads and merges before a conditional retry write with stable operation IDs', async () => {
    const remote = new Remote();
    remote.set(journal(2));
    const local = new MemoryJournalRepository(journal(1));
    const conditional = remote.compareAndSwap.bind(remote);
    let first = true;
    const write = vi.spyOn(remote,'compareAndSwap').mockImplementation(async (revision, content) => {
      if (first) { first = false; return false; } // The reply was lost and nothing committed.
      return conditional(revision, content);
    });
    const result = await new SyncEngine(local,remote).synchronize();
    expect(result).toEqual({attempts:2,uploaded:true,operationCount:2});
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenNthCalledWith(2,'1',expect.any(String));
    const ids = decodeJournal(remote.snapshot!.content).operations.map(operation => operation.id).sort();
    expect(ids).toEqual([op(1),op(2)].sort());
  });
});

describe('journal contention', () => {
  it('rejects exhausted conditional writes as journal contention', async () => {
    const remote = new Remote();
    remote.set(journal(2));
    const local = new MemoryJournalRepository(journal(1));
    const write = vi.spyOn(remote,'compareAndSwap').mockResolvedValue(false);
    const error = await new SyncEngine(local,remote).synchronize().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(JournalContentionError);
    expect(error).toMatchObject({code:'journal-contention'});
    expect(write).toHaveBeenCalledTimes(4);
    // Fetched operations are merged before publishing, so both survive a failed write.
    expect((await local.load()).operations.map(operation => operation.id).sort()).toEqual([op(1),op(2)].sort());
  });
  it('does not relabel an unknown provider failure as contention', async () => {
    const remote = new Remote();
    remote.set(journal(2));
    const local = new MemoryJournalRepository(journal(1));
    const failure = new Error('provider request failed');
    vi.spyOn(remote,'compareAndSwap').mockRejectedValue(failure);
    await expect(new SyncEngine(local,remote).synchronize()).rejects.toBe(failure);
  });
});

describe('journal v1 to v2 upgrade', () => {
  /** A v1-shaped document: book values carry only title, author and filename. */
  const v1Document = () => JSON.stringify({version:1,operations:[
    {id:op(1),parents:[],kind:'book',bookId:'1'.repeat(64),value:{title:'Book 1',author:'Author',filename:'a.epub'}},
    {id:op(2),parents:[op(1)],kind:'book',bookId:'1'.repeat(64),value:{title:'Book 1b',author:'Author',filename:'a.epub'}},
  ]});
  /** Separate v2 and v1 objects with a write log: v1 must never appear in it. */
  class TwoObjectRemote implements JournalProvider {
    v2: RemoteSnapshot | null = null;
    v1: RemoteSnapshot | null = null;
    writes: Array<{expected: string | null; content: string}> = [];
    legacyReads = 0;
    async read() { return this.v2 && {...this.v2}; }
    async readLegacy() { this.legacyReads++; return this.v1 && {...this.v1}; }
    async compareAndSwap(expected: string | null, content: string) {
      this.writes.push({expected,content});
      if ((this.v2?.revision ?? null) !== expected) return false;
      this.v2 = {content,revision:'v2-' + this.writes.length};
      return true;
    }
  }

  it('starts empty and writes nothing when neither object exists', async () => {
    const remote = new TwoObjectRemote();
    const result = await new SyncEngine(new MemoryJournalRepository(),remote).synchronize();
    expect(result).toEqual({attempts:1,uploaded:false,operationCount:0});
    expect(remote.writes).toEqual([]);
  });
  it('reads v2 only and ignores v1 when v2 exists', async () => {
    const remote = new TwoObjectRemote();
    remote.v2 = {content:encodeJournal(journal(2)),revision:'r2'};
    remote.v1 = {content:v1Document(),revision:'r1'};
    const local = new MemoryJournalRepository();
    await new SyncEngine(local,remote).synchronize();
    expect(remote.legacyReads).toBe(0);
    expect(await local.load()).toEqual(journal(2));
    expect(remote.writes).toEqual([]);
  });
  it('upgrades a v1-only remote by one create-only v2 write and leaves v1 untouched', async () => {
    const remote = new TwoObjectRemote();
    const v1 = {content:v1Document(),revision:'r1'};
    remote.v1 = {...v1};
    const local = new MemoryJournalRepository();
    const result = await new SyncEngine(local,remote).synchronize();
    expect(result).toEqual({attempts:1,uploaded:true,operationCount:2});
    expect(remote.writes).toHaveLength(1);
    expect(remote.writes[0].expected).toBeNull();
    const published = decodeJournal(remote.writes[0].content);
    expect(published.version).toBe(2);
    expect(published.operations.map(o => o.id).sort()).toEqual([op(1),op(2)]);
    expect(published.operations.find(o => o.id === op(2))!.parents).toEqual([op(1)]);
    expect(remote.v1).toEqual(v1);
    expect((await local.load()).operations).toHaveLength(2);
  });
  it('does not claim success when the v2 create-only write loses the race', async () => {
    const remote = new TwoObjectRemote();
    remote.v1 = {content:v1Document(),revision:'r1'};
    const losing = vi.spyOn(remote,'compareAndSwap').mockResolvedValue(false);
    await expect(new SyncEngine(new MemoryJournalRepository(),remote,2).synchronize()).rejects.toBeInstanceOf(JournalContentionError);
    expect(losing).toHaveBeenCalledTimes(2);
    expect(remote.v2).toBeNull();
  });
  it('propagates a failed v2 write and keeps fetched v1 operations locally', async () => {
    const remote = new TwoObjectRemote();
    remote.v1 = {content:v1Document(),revision:'r1'};
    vi.spyOn(remote,'compareAndSwap').mockRejectedValue(new Error('offline'));
    const local = new MemoryJournalRepository();
    await expect(new SyncEngine(local,remote).synchronize()).rejects.toThrow('offline');
    expect((await local.load()).operations).toHaveLength(2);
  });
  it('re-reads v1 on the next cycle after a failed v2 write and publishes then', async () => {
    const remote = new TwoObjectRemote();
    remote.v1 = {content:v1Document(),revision:'r1'};
    const local = new MemoryJournalRepository();
    const write = vi.spyOn(remote,'compareAndSwap').mockRejectedValueOnce(new Error('offline'));
    await expect(new SyncEngine(local,remote).synchronize()).rejects.toThrow('offline');
    expect(remote.v2).toBeNull();
    expect(remote.legacyReads).toBe(1);
    // The locally merged operations must not be mistaken for an already published v2 object.
    const result = await new SyncEngine(local,remote).synchronize();
    expect(remote.legacyReads).toBe(2);
    expect(write).toHaveBeenCalledTimes(2);
    expect(result).toEqual({attempts:1,uploaded:true,operationCount:2});
    expect(decodeJournal(remote.v2!.content).operations).toHaveLength(2);
  });
  it('rejects a malformed v1 object without writing v2', async () => {
    const remote = new TwoObjectRemote();
    remote.v1 = {content:'{"version":99}',revision:'r1'};
    await expect(new SyncEngine(new MemoryJournalRepository(),remote).synchronize()).rejects.toThrow();
    expect(remote.writes).toEqual([]);
  });
});

describe('two devices: fraction, finished marks and highlight clears', () => {
  const book = 'a'.repeat(64), at = '2026-12-19T12:00:00Z';
  const reading = (cfi: string, fraction: number): ReadingState => ({id:book,cfi,highlights:[],wordsPerMinute:240,fraction});
  class Device implements SyncStorage {
    private revision = 0;
    private sequence = 0;
    private document: string | null = null;
    private pending: PendingSnapshot | null = null;
    private nextId: number;
    readonly repo: PersistentJournalRepository;
    /** The canonical reading-state row, as the native store holds it. */
    row: ReadingState | null = null;
    constructor(seed: number) {
      this.nextId = seed;
      this.repo = new PersistentJournalRepository(this, () => op(this.nextId++));
    }
    async read(includePending: boolean) {
      return {revision:this.revision,document:this.document,pending:includePending ? this.pending : null};
    }
    async commit(revision: number, document: string, acknowledge?: number) {
      if (revision !== this.revision) return false;
      this.revision++;
      this.document = document;
      if (acknowledge !== undefined) this.pending = null;
      return true;
    }
    async applyHighlights(revision: number, document: string, _expected: ReadingState | null, next: ReadingState) {
      if (this.pending || revision !== this.revision) return false;
      this.revision++; this.document = document; this.row = next;
      return true;
    }
    async clearHighlights(request: HighlightClearRequest) {
      if (request.revision !== this.revision) return {outcome:'deferred' as const,reason:'stale-revision' as const};
      this.revision++; this.document = request.document;
      // As the state trigger does, stage a capture only when the payload changes.
      if (request.expected?.highlights.length) {
        this.row = {...request.expected,highlights:[]};
        this.pending = {sequence:++this.sequence,kind:'state',bookId:request.bookId,payload:JSON.stringify(this.row),capturedAt:at};
      }
      return {outcome:'applied' as const,revision:this.revision};
    }
    async saveBook() {
      this.pending = {sequence:++this.sequence,kind:'book',bookId:book,payload:JSON.stringify({id:book,title:'T',author:'A',filename:'a.epub'}),capturedAt:at};
      await this.repo.capture();
    }
    /** Materialize the merged highlights into the row. */
    async receive() {
      return (await this.repo.applyHighlights(this.row ?? emptyState(book)))!;
    }
    ids() { return (this.row?.highlights ?? []).map(h => h.id).sort(); }
    async clear() {
      const plan = await this.repo.planHighlightClear(book, this.row);
      expect(await this.repo.clearHighlights(plan!, op(9999))).toBe(true);
    }
    async operations() { return (await this.repo.load()).operations; }
    async save(state: ReadingState) {
      this.row = state;
      this.pending = {sequence:++this.sequence,kind:'state',bookId:state.id,payload:JSON.stringify(state),capturedAt:at};
      await this.repo.capture();
    }
    async finished() { return finishedOf(await this.repo.load(), book); }
    async unfinish() { return this.repo.setFinished(book, false, (await this.finished()).heads, at); }
    sync(remote: Remote) { return new SyncEngine(this.repo, remote).synchronize(); }
  }
  const pair = () => ({a:new Device(100), b:new Device(500), remote:new Remote()});
  const cycle = async (first: Device, second: Device, remote: Remote) => {
    await first.sync(remote); await second.sync(remote); await first.sync(remote);
  };

  it.each(['finisher first', 'unfinisher first'])('keeps a concurrent finish over an unfinish: %s', async order => {
    const {a,b,remote} = pair();
    await a.repo.setFinished(book, true, null, at);
    await b.repo.setFinished(book, true, null, at);
    await b.unfinish();
    if (order === 'finisher first') await cycle(a, b, remote); else await cycle(b, a, remote);
    expect((await a.finished()).finished).toBe(true);
    expect((await b.finished()).finished).toBe(true);
  });

  it('keeps finish, finish, unfinish unfinished after two cycles', async () => {
    const {a,b,remote} = pair();
    await a.repo.setFinished(book, true, null, at);
    await b.repo.setFinished(book, true, null, at);
    await cycle(a, b, remote);
    expect((await a.finished()).heads).toHaveLength(2);
    expect(await a.unfinish()).toBe('applied');
    await cycle(a, b, remote);
    await cycle(b, a, remote);
    expect((await a.finished()).finished).toBe(false);
    expect((await b.finished()).finished).toBe(false);
  });

  it('carries fraction and finished without changing the other position or echoing', async () => {
    const {a,b,remote} = pair();
    await a.save(reading('epubcfi(/6/2)', 0.4));
    await a.repo.setFinished(book, true, null, at);
    await b.save(reading('epubcfi(/6/8)', 0.7));
    await cycle(a, b, remote);
    const received = await b.repo.load();
    await b.save(reading('epubcfi(/6/8)', 0.7));
    expect(await b.repo.load()).toEqual(received);
    expect((await b.sync(remote)).uploaded).toBe(false);
    const progress = received.operations.filter(o => o.kind === 'progress').map(o => o.value);
    expect(progress).toHaveLength(2);
    expect(progress).toEqual(expect.arrayContaining([
      expect.objectContaining({cfi:'epubcfi(/6/2)',fraction:0.4,wordsPerMinute:240}),
      expect.objectContaining({cfi:'epubcfi(/6/8)',fraction:0.7,wordsPerMinute:240}),
    ]));
    expect((await b.finished()).finished).toBe(true);
  });

  it('keeps local operations through a provider failure and publishes each once', async () => {
    const {a,remote} = pair();
    await a.save(reading('epubcfi(/6/2)', 0.4));
    await a.repo.setFinished(book, true, null, at);
    vi.spyOn(remote, 'compareAndSwap').mockRejectedValueOnce(new Error('offline'));
    await expect(a.sync(remote)).rejects.toThrow('offline');
    expect((await a.repo.load()).operations).toHaveLength(2);
    expect(await a.sync(remote)).toMatchObject({uploaded:true,operationCount:2});
    expect(decodeJournal(remote.snapshot!.content)).toEqual(await a.repo.load());
  });

  const mark = (n: number, note = ''): Highlight =>
    ({id:op(n),cfi:'epubcfi(/6/2)',section:0,chapter:'One',offset:n,text:'Quote',note,createdAt:'2026-12-08'});
  const annotated = (highlights: Highlight[]): ReadingState => ({...reading('epubcfi(/6/2)', 0.4),highlights});
  /** A and B both hold the book and A's highlight 1. */
  async function shared() {
    const devices = pair(), {a,b,remote} = devices;
    await a.saveBook();
    await a.save(annotated([mark(1,'note')]));
    await cycle(a, b, remote);
    await b.receive();
    expect(b.ids()).toEqual([op(1)]);
    return devices;
  }

  it('removes cleared highlights on the other device for good, appending nothing on capture', async () => {
    const {a,b,remote} = await shared();
    await a.clear();
    const planned = await a.operations();
    await a.repo.capture();
    expect(await a.operations()).toEqual(planned);
    await cycle(a, b, remote);
    await b.receive();
    expect(b.ids()).toEqual([]);
    await b.save(b.row!);
    await cycle(b, a, remote);
    await a.receive();
    expect(a.ids()).toEqual([]);
    expect(b.ids()).toEqual([]);
  });

  it('keeps a highlight the clearing device never received', async () => {
    const {a,b,remote} = await shared();
    await b.save({...b.row!,highlights:[...b.row!.highlights,mark(2)]});
    await a.clear();
    await a.repo.capture();
    await cycle(a, b, remote);
    await a.receive();
    await b.receive();
    expect(a.ids()).toEqual([op(2)]);
    expect(b.ids()).toEqual([op(2)]);
  });

  it('sends a concurrent edit of a cleared highlight to annotation review', async () => {
    const {a,b,remote} = await shared();
    await b.save({...b.row!,highlights:[mark(1,'edited')]});
    await a.clear();
    await a.repo.capture();
    await cycle(a, b, remote);
    const key = book + '/highlight/' + op(1);
    for (const device of [a, b]) {
      expect((heads(await device.repo.load()).get(key) ?? []).map(head => head.value === null).sort()).toEqual([false,true]);
      expect((await device.receive()).deferred).toContain(key);
    }
    expect(a.ids()).toEqual([]);
    expect(b.row!.highlights[0].note).toBe('edited');
  });

  it('publishes journal-only tombstones without any local row or capture', async () => {
    const {a,b,remote} = pair();
    await a.saveBook();
    await a.save(annotated([mark(1)]));
    await cycle(a, b, remote);
    await b.clear();
    const planned = await b.operations();
    expect(await b.repo.capture()).toEqual({captured:0,pending:false});
    expect(b.row).toBeNull();
    await cycle(b, a, remote);
    expect(await a.operations()).toEqual(planned);
    await a.receive();
    expect(a.ids()).toEqual([]);
  });

  // OQ-18: heads that are all tombstones get none, so the live observed version of a local
  // highlight still differs from the cleared payload and capture appends one redundant tombstone.
  it('appends one redundant tombstone for a highlight already deleted elsewhere', async () => {
    const {a,b,remote} = await shared();
    await b.save({...b.row!,highlights:[]});
    await cycle(b, a, remote);
    await a.clear();
    const planned = await a.operations();
    await a.repo.capture();
    expect(await a.operations()).toHaveLength(planned.length + 1);
  });

});
