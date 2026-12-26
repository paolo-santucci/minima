/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { SyncCoordinator, type CaptureControl, type CaptureProgress } from './coordinator';
import { MemoryJournalRepository } from './engine';
import { appendChange, emptyJournal, encodeJournal, type Journal } from './journal';

const book = appendChange(emptyJournal(),{kind:'book',bookId:'a'.repeat(64),
  value:{title:'Book',author:'Author',filename:'a.epub'}},'00000000-0000-4000-8000-000000000001',[]);

function setup() {
  const repository = new MemoryJournalRepository();
  const local = {
    load: () => repository.load(),
    merge: (incoming: Journal) => repository.merge(incoming),
    capture: vi.fn(async (_max: number, _control?: CaptureControl) => {
      await repository.merge(book);
      return {captured:1,pending:false};
    }),
  };
  const remote = {read:vi.fn(async () => null),readLegacy:vi.fn(async () => null),compareAndSwap:vi.fn(async (_revision:string|null,_content:string) => true)};
  const publications = {beforePublish:vi.fn(async () => {})};
  const coordinator = new SyncCoordinator(local,remote,publications);
  return {local,remote,publications,coordinator};
}

// Caller-owned sentinel: a checkpoint after `limit` calls throws it so a test can
// prove the next capture never starts. The coordinator only propagates it.
const sentinel = new Error('foreground cancelled');
class StopAfter implements CaptureControl {
  readonly progress: CaptureProgress[] = [];
  private calls = 0;
  constructor(private readonly limit = Number.POSITIVE_INFINITY) {}
  checkpoint(): void { if (++this.calls >= this.limit) throw sentinel; }
  onCapture(progress: CaptureProgress): void { this.progress.push(progress); }
}

describe('bounded sync cycle', () => {
  it('captures local changes before reading remote and prepares bytes before publishing',async () => {
    const {local,remote,publications,coordinator} = setup();
    remote.read.mockImplementationOnce(async () => {
      expect(await local.load()).toEqual(book);
      return null;
    });
    publications.beforePublish.mockImplementationOnce(async () => {
      expect(remote.compareAndSwap).not.toHaveBeenCalled();
    });
    expect(await coordinator.run()).toEqual({status:'reconciled',captured:1,
      result:{attempts:1,uploaded:true,operationCount:1}});
    expect(local.capture).toHaveBeenCalledWith(128);
    expect(publications.beforePublish).toHaveBeenCalledWith(emptyJournal(),book);
    expect(remote.compareAndSwap).toHaveBeenCalledWith(null,encodeJournal(book));
  });

  it('describes the captured books before reading remote',async () => {
    const {local,remote,publications} = setup();
    const steps: string[] = [];
    local.capture.mockImplementation(async () => { steps.push('capture'); return {captured:0,pending:false}; });
    remote.read.mockImplementation(async () => { steps.push('read'); return null; });
    const describe = async () => { steps.push('describe'); };
    await new SyncCoordinator({...local,describe},remote,publications).run();
    expect(steps).toEqual(['capture','describe','read']);
  });

  it('describes nothing while local work awaits capture',async () => {
    const {local,remote,publications} = setup();
    local.capture.mockResolvedValue({captured:1,pending:true});
    const describe = vi.fn(async () => {});
    await new SyncCoordinator({...local,describe},remote,publications).run();
    expect(describe).not.toHaveBeenCalled();
  });

  it('keeps publication failure retryable without writing the journal',async () => {
    const {local,remote,publications,coordinator} = setup();
    publications.beforePublish.mockRejectedValueOnce(new Error('missing bytes'));
    await expect(coordinator.run()).rejects.toThrow('missing bytes');
    expect(remote.compareAndSwap).not.toHaveBeenCalled();
    expect(await local.load()).toEqual(book);
    expect((await coordinator.run()).status).toBe('reconciled');
  });

  it('rejects overlapping cycles and releases the guard after capture errors',async () => {
    const {local,remote,coordinator} = setup();
    let fail!: (reason: Error) => void;
    local.capture.mockImplementationOnce(() => new Promise((_resolve,reject) => { fail = reject; }));
    const first = coordinator.run();
    await expect(coordinator.run()).rejects.toThrow('already running');
    fail(new Error('capture failed'));
    await expect(first).rejects.toThrow('capture failed');
    expect(remote.read).not.toHaveBeenCalled();
    expect((await coordinator.run()).status).toBe('reconciled');
  });
});

describe('capture drain', () => {
  it('drains every batch before any provider read and reports cumulative progress',async () => {
    const {local,remote,coordinator} = setup();
    const batches = [{captured:128,pending:true},{captured:128,pending:true},{captured:44,pending:false}];
    local.capture.mockImplementation(async () => batches.shift() ?? {captured:0,pending:false});
    const progress: CaptureProgress[] = [];
    const readsWhilePending: number[] = [];
    const cycle = await coordinator.run({
      checkpoint: () => {},
      onCapture: (p) => { progress.push(p); if (p.pending) readsWhilePending.push(remote.read.mock.calls.length); },
    });
    expect(progress).toEqual([
      {batches:1,captured:128,pending:true},
      {batches:2,captured:256,pending:true},
      {batches:3,captured:300,pending:false},
    ]);
    // Zero provider reads while any batch reported pending work.
    expect(readsWhilePending).toEqual([0,0]);
    expect(remote.read).toHaveBeenCalledTimes(1);
    expect(cycle).toMatchObject({status:'reconciled',captured:300,
      progress:{batches:3,captured:300,pending:false}});
  });

  it('defers after the eight-batch budget with a remaining-work indicator and no provider I/O',async () => {
    const {local,remote,coordinator} = setup();
    local.capture.mockResolvedValue({captured:128,pending:true});
    const control = new StopAfter();
    const cycle = await coordinator.run(control);
    expect(local.capture).toHaveBeenCalledTimes(8);
    expect(control.progress[control.progress.length-1]).toEqual({batches:8,captured:1024,pending:true});
    expect(remote.read).not.toHaveBeenCalled();
    expect(cycle).toMatchObject({status:'deferred',captured:1024,
      progress:{batches:8,captured:1024,pending:true}});
    // A boolean remaining-work indicator, never an exhaustive remaining count.
    expect(Object.hasOwn(cycle,'remaining')).toBe(false);
    expect(cycle.progress && Object.hasOwn(cycle.progress,'remaining')).toBe(false);
    expect(cycle.captured).toBeLessThanOrEqual(1024);
  });

  it('propagates a capture failure while keeping committed progress and zero provider calls',async () => {
    const {local,remote,coordinator} = setup();
    local.capture
      .mockResolvedValueOnce({captured:128,pending:true})
      .mockResolvedValueOnce({captured:128,pending:true})
      .mockRejectedValueOnce(new Error('capture failed'));
    const control = new StopAfter();
    await expect(coordinator.run(control)).rejects.toThrow('capture failed');
    expect(control.progress[control.progress.length-1]).toEqual({batches:2,captured:256,pending:true});
    expect(remote.read).not.toHaveBeenCalled();
    // The admission guard is released only after settlement, even on failure.
    expect((await coordinator.run()).status).toBe('reconciled');
  });

  it('stops at a control checkpoint before the next capture',async () => {
    const {local,remote,coordinator} = setup();
    local.capture.mockResolvedValue({captured:128,pending:true});
    await expect(coordinator.run(new StopAfter(3))).rejects.toBe(sentinel);
    expect(local.capture).toHaveBeenCalledTimes(1);
    expect(remote.read).not.toHaveBeenCalled();
  });
});
