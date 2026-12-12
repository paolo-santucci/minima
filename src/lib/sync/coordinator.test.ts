/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { SyncCoordinator } from './coordinator';
import { MemoryJournalRepository } from './engine';
import { appendChange, emptyJournal, encodeJournal } from './journal';

const book = appendChange(emptyJournal(),{kind:'book',bookId:'a'.repeat(64),
  value:{title:'Book',author:'Author',filename:'a.epub'}},'00000000-0000-4000-8000-000000000001',[]);

function setup() {
  const repository = new MemoryJournalRepository();
  const local = {
    load: () => repository.load(),
    merge: (incoming: typeof book) => repository.merge(incoming),
    capture: vi.fn(async (_max: number) => {
      await repository.merge(book);
      return {captured:1,pending:false};
    }),
  };
  const remote = {read:vi.fn(async () => null),compareAndSwap:vi.fn(async (_revision:string|null,_content:string) => true)};
  const publications = {beforePublish:vi.fn(async () => {})};
  const coordinator = new SyncCoordinator(local,remote,publications);
  return {local,remote,publications,coordinator};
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

  it('defers network access while the outbox still has work',async () => {
    const {local,remote,coordinator} = setup();
    local.capture.mockResolvedValueOnce({captured:128,pending:true});
    expect(await coordinator.run()).toEqual({status:'deferred',captured:128});
    expect(remote.read).not.toHaveBeenCalled();
    expect((await coordinator.run()).status).toBe('reconciled');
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
