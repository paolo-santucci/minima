/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';

import type { CatalogueRun, CatalogueSummary } from './catalogue-run';
import type { SyncCycle } from './coordinator';
import type { DiscoveryStage } from './discovery-cycle';
import {
  ForegroundSessionOwner,
  type AcquiredRun,
  type ForegroundAcquisition,
  type ForegroundCycle,
  type ForegroundFinalization,
  type ForegroundProjection,
} from './foreground-session';
import type { ProviderSession } from './provider-session';
import { syncNow } from './sync-now';

const SESSION: ProviderSession = { kind: 'webdav', session: 3, destination: 'https://dav.example.test/books' };
const SCOPE = { configurationId: 'c', kind: 'webdav' as const, destination: SESSION.destination };
const TICKET: AcquiredRun = { requestId: '1', runId: 'run-1', provider: SESSION, scope: SCOPE, lastSuccess: null };
const REPORT = { status: 'complete' as const, added: 1, changed: 0, removed: 0, pendingExtraction: 1 };
const LISTED: DiscoveryStage = { kind: 'listed', session: SESSION, report: REPORT, fallback: null };
const RECONCILED: SyncCycle = { status: 'reconciled', captured: 0, result: { attempts: 1, uploaded: false, operationCount: 0 } };

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function setup(options: {
  acquire?: ForegroundAcquisition['acquire'];
  run?: ForegroundCycle['run'];
  discovery?: DiscoveryStage;
  projection?: ForegroundProjection;
  reading?: Promise<CatalogueSummary>;
} = {}) {
  const log: string[] = [];
  const acquire = vi.fn(options.acquire ?? (async () => TICKET));
  const finish = vi.fn<ForegroundFinalization['finish']>(async (input) => {
    log.push('finish');
    return input.terminal === 'reconciled'
      ? { terminal: 'reconciled', lastSuccess: { scope: SCOPE, completedAt: 'now' } }
      : { terminal: input.terminal };
  });
  const run = vi.fn<ForegroundCycle['run']>(
    options.run ?? (async () => ({ ...RECONCILED, discovery: options.discovery ?? LISTED })),
  );
  const session = new ForegroundSessionOwner({
    acquisition: { acquire },
    cancellation: { cancel: async () => ({ cancelRequested: true }) },
    finalization: { finish },
    cycle: () => ({ run }),
    nextRequestId: () => '1',
    projection: options.projection,
  });
  const empty: CatalogueSummary = { queue: null, unread: 0 };
  const catalogue = {
    start: vi.fn<CatalogueRun['start']>(() => {
      log.push('catalogue');
      return options.reading ?? Promise.resolve(empty);
    }),
    cancel: vi.fn<CatalogueRun['cancel']>(async () => { await options.reading; }),
  };
  return { sync: syncNow({ session, catalogue }), session, catalogue, acquire, run, log };
}

describe('syncNow', () => {
  it('starts the catalogue run only after finalization and projection', async () => {
    const gate = deferred();
    const entered = deferred();
    const { sync, catalogue, log } = setup({
      projection: async () => {
        log.push('projection');
        entered.resolve();
        await gate.promise;
        return undefined;
      },
    });
    const done = sync.start();
    await entered.promise;
    expect(catalogue.start).not.toHaveBeenCalled();
    gate.resolve();
    await done;
    expect(log).toEqual(['finish', 'projection', 'catalogue']);
    expect(catalogue.start).toHaveBeenCalledWith(SESSION, REPORT);
    expect(sync.busy).toBe(false);
  });

  it('coalesces a second start during the run and during the reading', async () => {
    const reading = deferred<CatalogueSummary>();
    const { sync, catalogue, acquire, run } = setup({ reading: reading.promise });
    const first = sync.start();
    expect(sync.start()).toBe(first);
    await vi.waitFor(() => expect(catalogue.start).toHaveBeenCalled());
    expect(sync.busy).toBe(true);
    expect(sync.start()).toBe(first);
    reading.resolve({ queue: null, unread: 0 });
    await first;
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(catalogue.start).toHaveBeenCalledTimes(1);
  });

  it('still reads after a deferred capture', async () => {
    const { sync, catalogue } = setup({ run: async () => ({ status: 'deferred', captured: 1, discovery: LISTED }) });
    await sync.start();
    expect(catalogue.start).toHaveBeenCalledTimes(1);
  });

  it('reads nothing when admission is refused', async () => {
    const { sync, catalogue, run } = setup({
      acquire: async () => { throw Object.assign(new Error('busy'), { code: 'contention' }); },
    });
    await sync.start();
    expect(run).not.toHaveBeenCalled();
    expect(catalogue.start).not.toHaveBeenCalled();
  });

  it('reads nothing when the folder was not listed', async () => {
    const { sync, catalogue } = setup({ discovery: { kind: 'not-listed', code: 'offline' } });
    await sync.start();
    expect(catalogue.start).not.toHaveBeenCalled();
  });

  it('resolves a dispose during listing and ignores the later reply', async () => {
    const reply = deferred();
    const entered = deferred();
    const { sync, catalogue } = setup({
      run: async (control) => {
        entered.resolve();
        await reply.promise;
        control.checkpoint();
        return { ...RECONCILED, discovery: LISTED };
      },
    });
    const done = sync.start();
    await entered.promise;
    const disposed = sync.dispose();
    reply.resolve();
    await disposed;
    await done;
    expect(catalogue.start).not.toHaveBeenCalled();
    await expect(sync.start()).rejects.toThrow('disposed');
  });

  it('reads nothing when disposed after finalization, during projection', async () => {
    const gate = deferred();
    const entered = deferred();
    const { sync, catalogue } = setup({
      projection: async () => {
        entered.resolve();
        await gate.promise;
        return undefined;
      },
    });
    const done = sync.start();
    await entered.promise;
    const disposed = sync.dispose();
    gate.resolve();
    await Promise.all([disposed, done]);
    expect(catalogue.start).not.toHaveBeenCalled();
  });

  it('aborts the reading on dispose and waits for it', async () => {
    const reading = deferred<CatalogueSummary>();
    const { sync, catalogue } = setup({ reading: reading.promise });
    const done = sync.start();
    await vi.waitFor(() => expect(catalogue.start).toHaveBeenCalled());
    let settled = false;
    const disposed = sync.dispose().then(() => { settled = true; });
    expect(catalogue.cancel).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(settled).toBe(false);
    reading.resolve({ queue: null, unread: 0 });
    await Promise.all([disposed, done]);
    expect(settled).toBe(true);
  });
});
