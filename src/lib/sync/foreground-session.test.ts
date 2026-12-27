/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

import type { CaptureControl, SyncCycle } from './coordinator';
import { JournalContentionError } from './engine';
import {
  formatOutcome,
  mapForegroundStatus,
  type JournalScope,
  type JournalSuccessView,
  type StatusReason,
} from './foreground-status';
import {
  ForegroundSessionOwner,
  type AcquiredRun,
  type ForegroundAcquisition,
  type ForegroundCancellation,
  type ForegroundCovers,
  type ForegroundCycle,
  type ForegroundCycleFactory,
  type ForegroundFinalization,
  type ForegroundFinishResult,
  type ForegroundOutcome,
  type ForegroundProjection,
  type ForegroundStateSnapshot,
} from './foreground-session';
import { PreparationError } from './publications';
import type { ProviderSession } from './provider-session';

const SCOPE: JournalScope = {
  configurationId: 'config-opaque-7f3a',
  kind: 'webdav',
  destination: 'https://dav.example.test/books',
};

const SESSION: ProviderSession = {
  kind: 'webdav',
  session: 9,
  destination: SCOPE.destination,
};

const SUCCESS: JournalSuccessView = { scope: SCOPE, completedAt: '2026-12-12T10:00:00Z' };
const COMPLETION: JournalSuccessView = { scope: SCOPE, completedAt: '2026-12-12T11:00:00Z' };

const TICKET: AcquiredRun = {
  requestId: '1',
  runId: 'run-1',
  provider: SESSION,
  scope: SCOPE,
  lastSuccess: SUCCESS,
};

const RECONCILED: SyncCycle = {
  status: 'reconciled',
  captured: 1,
  result: { attempts: 1, uploaded: true, operationCount: 1 },
  progress: { batches: 1, captured: 1, pending: false },
};

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

/** Explicit barrier: no sleeps, every test releases the port it paused. */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface SetupOptions {
  readonly acquire?: ForegroundAcquisition['acquire'];
  readonly run?: ForegroundCycle['run'];
  readonly nextRequestId?: () => string;
  readonly projection?: ForegroundProjection;
  readonly covers?: ForegroundCovers;
}

function setup(options: SetupOptions = {}) {
  let sequence = 0;
  const acquisition = {
    acquire: vi.fn<ForegroundAcquisition['acquire']>(options.acquire ?? (async () => TICKET)),
  };
  const cancellation = {
    cancel: vi.fn<ForegroundCancellation['cancel']>(async () => ({ cancelRequested: true })),
  };
  const finalization = {
    finish: vi.fn<ForegroundFinalization['finish']>(async input =>
      input.terminal === 'reconciled'
        ? { terminal: 'reconciled', lastSuccess: COMPLETION }
        : { terminal: input.terminal },
    ),
  };
  const sessions: ProviderSession[] = [];
  const cycle = vi.fn<ForegroundCycleFactory>(provider => {
    sessions.push(provider);
    return {
      run:
        options.run ??
        (async (control: CaptureControl) => {
          control.onCapture({ batches: 1, captured: 1, pending: false });
          return RECONCILED;
        }),
    };
  });
  const nextRequestId = vi.fn(options.nextRequestId ?? (() => String(++sequence)));
  const owner = new ForegroundSessionOwner({
    acquisition,
    cancellation,
    finalization,
    cycle,
    nextRequestId,
    projection: options.projection,
    covers: options.covers,
  });
  return { owner, acquisition, cancellation, finalization, cycle, nextRequestId, sessions };
}

/** A cycle paused after it starts, released on demand by the test. */
function pausedCycle() {
  const entered = deferred<void>();
  const gate = deferred<void>();
  const run: ForegroundCycle['run'] = async control => {
    entered.resolve();
    await gate.promise;
    // The owner's control throws its private marker once cancellation is requested.
    control.checkpoint();
    return RECONCILED;
  };
  return { entered, gate, run };
}

/** Records each distinct progress value; a terminal publish repeats the last one. */
function progressSink(into: unknown[]): (snapshot: ForegroundStateSnapshot) => void {
  let previous: string | null = null;
  return snapshot => {
    if (snapshot.progress === null) return;
    const text = JSON.stringify(snapshot.progress);
    if (text === previous) return;
    previous = text;
    into.push(snapshot.progress);
  };
}

/** The eligibility/run snapshot the status surface consumes. */
function statusOf(outcome: ForegroundOutcome) {
  return mapForegroundStatus({
    runtime: 'supported',
    secureStorage: 'available',
    provider: {
      kind: 'webdav',
      destination: SCOPE.destination,
      active: true,
      verification: 'verified',
      credentialPresent: true,
    },
    consent: 'recorded',
    preparation: 'composed',
    currentScope: SCOPE,
    lastSuccess: SUCCESS,
    run: { phase: 'finished', outcome },
  }, new Date());
}

describe('single flight and application ownership', () => {
  it('runs a cycle given to one start for that run only, and never coalesces it', async () => {
    const { owner, cycle } = setup();
    const own = vi.fn(cycle.getMockImplementation()!);
    const running = owner.start(own);
    await expect(owner.start(own)).rejects.toThrow('busy');
    expect((await running).terminal).toBe('reconciled');
    expect(own).toHaveBeenCalledTimes(1);
    expect(cycle).not.toHaveBeenCalled();
    await owner.start();
    expect(cycle).toHaveBeenCalledTimes(1);
  });

  it('coalesces duplicate starts onto one acquisition and one cycle', async () => {
    const gate = deferred<AcquiredRun>();
    const { owner, acquisition, cycle, finalization, sessions } = setup({
      acquire: () => gate.promise,
    });

    const first = owner.start();
    const second = owner.start();
    expect(second).toBe(first);
    expect(acquisition.acquire).toHaveBeenCalledTimes(1);
    expect(acquisition.acquire).toHaveBeenCalledWith('1');
    expect(cycle).not.toHaveBeenCalled();
    expect(owner.snapshot()).toMatchObject({ phase: 'admitted', cancelRequested: false });

    gate.resolve(TICKET);
    const [a, b] = await Promise.all([first, second]);
    expect(b).toBe(a);
    expect(a.terminal).toBe('reconciled');
    expect(cycle).toHaveBeenCalledTimes(1);
    expect(sessions).toEqual([SESSION]);
    expect(owner.snapshot().scope).toEqual(SCOPE);
    expect(finalization.finish).toHaveBeenCalledTimes(1);
    expect(finalization.finish).toHaveBeenCalledWith({ runId: TICKET.runId, terminal: 'reconciled' });
  });

  it('admits a new run only after the settled one releases admission', async () => {
    const { owner, acquisition, nextRequestId } = setup();
    const first = await owner.start();
    expect(first.terminal).toBe('reconciled');
    const second = await owner.start();
    expect(second.terminal).toBe('reconciled');
    expect(acquisition.acquire).toHaveBeenCalledTimes(2);
    expect(acquisition.acquire).toHaveBeenNthCalledWith(2, '2');
    expect(nextRequestId).toHaveBeenCalledTimes(2);
  });
});

describe('cooperative cancellation', () => {
  it('cancels a late-acquired ticket without a cycle, ordering native cancel before finish', async () => {
    const gate = deferred<AcquiredRun>();
    const order: string[] = [];
    const { owner, acquisition, cancellation, finalization, cycle } = setup({
      acquire: () => gate.promise,
    });
    cancellation.cancel.mockImplementation(async target => {
      order.push('cancel:' + ('runId' in target ? 'runId' : 'requestId'));
      return { cancelRequested: true };
    });
    finalization.finish.mockImplementation(async input => {
      order.push('finish:' + input.terminal);
      return { terminal: 'cancelled' };
    });

    const started = owner.start();
    owner.cancel();
    expect(owner.snapshot().cancelRequested).toBe(true);
    // The caller-known correlation targets the native reservation before a run ID exists.
    expect(cancellation.cancel).toHaveBeenCalledWith({ requestId: '1' });
    // Finalization waits for the in-progress acquisition; no cycle is dispatched.
    expect(finalization.finish).not.toHaveBeenCalled();
    expect(cycle).not.toHaveBeenCalled();

    gate.resolve(TICKET);
    const outcome = await started;
    expect(outcome.terminal).toBe('cancelled');
    expect(outcome.reason).toBe('foreground-cancelled');
    expect(outcome.journal).toBe('not-attempted');
    expect(outcome.progress).toEqual({ batches: 0, captured: 0, pending: false, cancelRequested: true });
    expect(outcome.lastSuccess).toEqual(SUCCESS);
    expect(cycle).not.toHaveBeenCalled();
    expect(order).toEqual(['cancel:requestId', 'finish:cancelled']);
    expect(finalization.finish).toHaveBeenCalledWith({ runId: TICKET.runId, terminal: 'cancelled' });
  });

  it('accepts cancellation during a cycle and reports cancelled after settlement', async () => {
    const { entered, gate, run } = pausedCycle();
    const { owner, cancellation, finalization } = setup({ run });

    const started = owner.start();
    await entered.promise;
    owner.cancel();
    expect(owner.snapshot()).toMatchObject({ phase: 'admitted', cancelRequested: true, outcome: null });
    expect(owner.start()).toBe(started);
    expect(finalization.finish).not.toHaveBeenCalled();

    gate.resolve();
    const outcome = await started;
    expect(outcome.terminal).toBe('cancelled');
    expect(outcome.reason).toBe('foreground-cancelled');
    expect(outcome.lastSuccess).toEqual(SUCCESS);
    expect(cancellation.cancel).toHaveBeenCalledWith({ runId: TICKET.runId });
    expect(finalization.finish).toHaveBeenCalledTimes(1);
    expect(finalization.finish).toHaveBeenCalledWith({ runId: TICKET.runId, terminal: 'cancelled' });
  });

  it('maps a native cancellation rejection to a fixed error and holds admission until settlement', async () => {
    const { entered, gate, run } = pausedCycle();
    const { owner, cancellation, finalization } = setup({ run });
    const rejection = deferred<{ cancelRequested: boolean }>();
    cancellation.cancel.mockReturnValue(rejection.promise);

    const started = owner.start();
    await entered.promise;
    owner.cancel();
    gate.resolve();
    // The cycle has stopped cooperatively, but native cancellation is still unresolved.
    expect(owner.start()).toBe(started);

    rejection.reject({ code: 'storage-error', message: 'raw text never becomes a reason' });
    const outcome = await started;
    expect(outcome.terminal).toBe('failed');
    expect(outcome.reason).toBe('storage-error');
    expect(outcome.lastSuccess).toEqual(SUCCESS);
    expect(finalization.finish).toHaveBeenCalledWith({ runId: TICKET.runId, terminal: 'failed' });
    expect(JSON.stringify(outcome)).not.toContain('raw text never becomes a reason');

    const next = owner.start();
    expect(next).not.toBe(started);
    expect((await next).terminal).toBe('reconciled');
  });
});

describe('disposal and observers', () => {
  it('dispose invalidates observers and token, cancels and ignores a late completion', async () => {
    const { entered, gate, run } = pausedCycle();
    const { owner, cancellation } = setup({ run });
    const seen: ForegroundStateSnapshot[] = [];
    const observer = vi.fn((snapshot: ForegroundStateSnapshot) => seen.push(snapshot));
    owner.subscribe(observer);
    const detached = vi.fn((_snapshot: ForegroundStateSnapshot) => undefined);
    const detach = owner.subscribe(detached);
    detach();
    const detachedCalls = detached.mock.calls.length;

    const started = owner.start();
    await entered.promise;
    const runToken = owner.snapshot().token;
    const beforeDispose = observer.mock.calls.length;

    const disposing = owner.dispose();
    expect(cancellation.cancel).toHaveBeenCalledWith({ runId: TICKET.runId });
    gate.resolve();
    await disposing;
    const outcome = await started;

    expect(outcome.terminal).toBe('cancelled');
    expect(observer.mock.calls.length).toBe(beforeDispose);
    expect(detached.mock.calls.length).toBe(detachedCalls);
    expect(owner.snapshot()).toMatchObject({ phase: 'idle', outcome: null });
    expect(owner.snapshot().token).toBeGreaterThan(runToken);
    // Every notification while the run was live carried its own run token.
    expect(seen.slice(1).every(snapshot => snapshot.token === runToken)).toBe(true);
    await expect(owner.start()).rejects.toThrow();
  });

  it('exposes immutable snapshots with the current scope and cumulative progress', async () => {
    const { owner, finalization } = setup();
    finalization.finish.mockImplementation(async () => ({
      terminal: 'reconciled',
      lastSuccess: COMPLETION,
    }));
    const tokens: number[] = [];
    const progress: unknown[] = [];
    owner.subscribe(snapshot => tokens.push(snapshot.token));
    owner.subscribe(progressSink(progress));

    const outcome = await owner.start();
    expect(outcome.terminal).toBe('reconciled');
    expect(owner.snapshot()).toMatchObject({ phase: 'finished', scope: SCOPE, outcome });
    expect(tokens.slice(1).every(token => token === owner.snapshot().token)).toBe(true);
    expect(progress).toEqual([{ batches: 1, captured: 1, pending: false, cancelRequested: false }]);
  });
});

describe('explicit outcomes', () => {
  it('reports cumulative capture progress and separate journal, content and application results', async () => {
    const run: ForegroundCycle['run'] = async control => {
      control.onCapture({ batches: 1, captured: 128, pending: true });
      control.onCapture({ batches: 2, captured: 256, pending: true });
      control.onCapture({ batches: 3, captured: 300, pending: false });
      return {
        status: 'reconciled',
        captured: 300,
        result: {
          attempts: 1,
          uploaded: true,
          operationCount: 3,
          preparation: { verifiedObjects: 2, scope: 'new-references-only' },
        },
        progress: { batches: 3, captured: 300, pending: false },
      };
    };
    const { owner, finalization } = setup({ run });
    finalization.finish.mockImplementation(async () => ({
      terminal: 'reconciled',
      lastSuccess: COMPLETION,
    }));
    const progress: unknown[] = [];
    owner.subscribe(progressSink(progress));

    const outcome = await owner.start();
    expect(progress).toEqual([
      { batches: 1, captured: 128, pending: true, cancelRequested: false },
      { batches: 2, captured: 256, pending: true, cancelRequested: false },
      { batches: 3, captured: 300, pending: false, cancelRequested: false },
    ]);
    expect(outcome).toEqual({
      terminal: 'reconciled',
      journal: 'converged',
      content: { status: 'prepared', verifiedObjects: 2, scope: 'new-references-only' },
      application: 'not-applied',
      progress: { batches: 3, captured: 300, pending: false, cancelRequested: false },
      reason: null,
      lastSuccess: COMPLETION,
    });
    const rows = formatOutcome(outcome);
    expect(rows.map(row => row.outcome)).toEqual(['journal', 'content', 'application']);
    expect(rows[2]?.value).toBe('Not applied');
  });

  it('reports a bounded deferral as pending work with the captured count', async () => {
    const deferredCycle: SyncCycle = {
      status: 'deferred',
      captured: 300,
      progress: { batches: 3, captured: 300, pending: true },
    };
    const run: ForegroundCycle['run'] = async control => {
      control.onCapture({ batches: 1, captured: 128, pending: true });
      control.onCapture({ batches: 2, captured: 256, pending: true });
      control.onCapture({ batches: 3, captured: 300, pending: true });
      return deferredCycle;
    };
    const { owner, finalization } = setup({ run });
    finalization.finish.mockImplementation(async () => ({ terminal: 'deferred' }));

    const outcome = await owner.start();
    expect(outcome).toMatchObject({
      terminal: 'deferred',
      journal: 'not-attempted',
      content: { status: 'not-checked' },
      application: 'not-applied',
      progress: { batches: 3, captured: 300, pending: true, cancelRequested: false },
      reason: 'capture-budget',
      lastSuccess: SUCCESS,
    });
    expect(statusOf(outcome)).toMatchObject({ state: 'pending', reason: 'capture-budget' });
    expect(finalization.finish).toHaveBeenCalledWith({ runId: TICKET.runId, terminal: 'deferred' });
  });

  it('maps cycle failures through the closed taxonomy without advancing last success', async () => {
    const cases: ReadonlyArray<readonly [unknown, StatusReason, string]> = [
      [new JournalContentionError(), 'journal-contention', 'conflict'],
      [{ code: 'offline', message: 'RAW-PROVIDER-BODY' }, 'offline', 'offline'],
      [{ code: 'contention', message: 'RAW-SETTINGS-BODY' }, 'contention', 'error'],
      [{ code: 'provider-request-failed', message: 'RAW-PROVIDER-BODY' }, 'provider-request-failed', 'error'],
      [new Error('RAW-PROVIDER-BODY'), 'provider-request-failed', 'error'],
    ];

    for (const [error, reason, state] of cases) {
      const { owner, finalization } = setup({
        run: async () => {
          throw error;
        },
      });
      const outcome = await owner.start();
      expect(outcome.terminal, String(reason)).toBe('failed');
      expect(outcome.reason, String(reason)).toBe(reason);
      expect(outcome.journal, String(reason)).toBe('incomplete');
      // A failure never advances durable completion; only the acquired historical value survives.
      expect(outcome.lastSuccess, String(reason)).toEqual(SUCCESS);
      expect(statusOf(outcome).state, String(reason)).toBe(state);
      expect(JSON.stringify(outcome), String(reason)).not.toContain('RAW-');
      expect(finalization.finish).toHaveBeenCalledWith({
        runId: TICKET.runId,
        terminal: 'failed',
      });
    }
  });

  it('carries the aggregate preparation count as incomplete content', async () => {
    const { owner } = setup({
      run: async () => {
        throw new PreparationError(1, 'provider-request-failed');
      },
    });
    const outcome = await owner.start();
    expect(outcome.terminal).toBe('failed');
    expect(outcome.reason).toBe('provider-request-failed');
    expect(outcome.content).toEqual({
      status: 'incomplete',
      verifiedObjects: 1,
      scope: 'new-references-only',
    });
  });

  it('never reports success for a stale finalization', async () => {
    const { owner, finalization } = setup();
    finalization.finish.mockImplementation(async () => ({ terminal: 'stale' }));
    const outcome = await owner.start();
    expect(outcome.terminal).toBe('stale');
    expect(outcome.reason).toBe('stale-session');
    expect(outcome.lastSuccess).toEqual(SUCCESS);
    expect(statusOf(outcome).state).toBe('error');
  });

  it('fails closed when native reports a reconcile this run never reached', async () => {
    const deferredCycle: SyncCycle = {
      status: 'deferred',
      captured: 128,
      progress: { batches: 1, captured: 128, pending: true },
    };
    const { owner, finalization } = setup({ run: async () => deferredCycle });
    // An inconsistent reply: a deferral request answered with a completion.
    finalization.finish.mockImplementation(async () => ({
      terminal: 'reconciled',
      lastSuccess: COMPLETION,
    }));

    const outcome = await owner.start();
    expect(finalization.finish).toHaveBeenCalledWith({ runId: TICKET.runId, terminal: 'deferred' });
    expect(outcome.terminal).toBe('failed');
    expect(outcome.reason).toBe('provider-request-failed');
    expect(outcome.journal).toBe('incomplete');
    // The unmatched reply is never adopted as the current success.
    expect(outcome.lastSuccess).toEqual(SUCCESS);
    expect(statusOf(outcome).state).toBe('error');
  });

  it('fails closed when an unexpected reconciled reply follows a failed cycle', async () => {
    const { owner, finalization } = setup({
      run: async () => {
        throw new JournalContentionError();
      },
    });
    finalization.finish.mockImplementation(async () => ({
      terminal: 'reconciled',
      lastSuccess: COMPLETION,
    }));

    const outcome = await owner.start();
    expect(finalization.finish).toHaveBeenCalledWith({ runId: TICKET.runId, terminal: 'failed' });
    expect(outcome.terminal).toBe('failed');
    // An inconsistent reply is the reported failure, never the engine's contention code.
    expect(outcome.reason).toBe('provider-request-failed');
    expect(outcome.journal).toBe('incomplete');
    expect(outcome.lastSuccess).toEqual(SUCCESS);
    expect(statusOf(outcome).state).toBe('error');
  });

  it('rejects a reconciled reply scoped to a replacement configuration as stale', async () => {
    const replacements: ReadonlyArray<readonly [string, JournalScope]> = [
      ['replacement configuration', { ...SCOPE, configurationId: 'config-opaque-replacement' }],
      ['different provider kind', { ...SCOPE, kind: 'dropbox' }],
      ['different destination', { ...SCOPE, destination: 'https://other.example.test/books' }],
    ];

    for (const [label, scope] of replacements) {
      const { owner, finalization } = setup();
      finalization.finish.mockImplementation(async () => ({
        terminal: 'reconciled',
        lastSuccess: { scope, completedAt: '2026-12-12T11:00:00Z' },
      }));

      const outcome = await owner.start();
      expect(outcome.terminal, label).toBe('stale');
      expect(outcome.reason, label).toBe('stale-session');
      expect(outcome.journal, label).toBe('incomplete');
      // A replacement grant's completion is never attributed to this run.
      expect(outcome.lastSuccess, label).toEqual(SUCCESS);
      expect(statusOf(outcome).state, label).toBe('error');
    }
  });

  it('fails closed on a native reply outside the finish contract', async () => {
    const { owner, finalization } = setup();
    finalization.finish.mockResolvedValue({
      terminal: 'made-up',
    } as unknown as ForegroundFinishResult);

    const outcome = await owner.start();
    expect(outcome.terminal).toBe('failed');
    expect(outcome.reason).toBe('provider-request-failed');
    expect(outcome.journal).toBe('incomplete');
    expect(outcome.lastSuccess).toEqual(SUCCESS);
    expect(JSON.stringify(outcome)).not.toContain('made-up');
  });

  it('ignores a start after disposal and never re-admits a finished run', async () => {
    const { owner, acquisition } = setup();
    await owner.start();
    await owner.dispose();
    await expect(owner.start()).rejects.toThrow('disposed');
    expect(acquisition.acquire).toHaveBeenCalledTimes(1);
  });
});

describe('projection stage', () => {
  const REPORT = { reviewedRevision: 3, publications: [] };

  it('runs after a finalized converged run and only adds its report', async () => {
    const projection = vi.fn<ForegroundProjection>(async () => REPORT);
    const { owner, finalization } = setup({ projection });
    expect(projection).not.toHaveBeenCalled();

    const outcome = await owner.start();

    expect(projection).toHaveBeenCalledTimes(1);
    expect(finalization.finish.mock.invocationCallOrder[0])
      .toBeLessThan(projection.mock.invocationCallOrder[0]);
    expect(outcome).toMatchObject({
      terminal: 'reconciled',
      journal: 'converged',
      application: 'not-applied',
      materialization: REPORT,
    });
  });

  it('does not run when the journal did not converge', async () => {
    const projection = vi.fn<ForegroundProjection>(async () => REPORT);
    const deferredRun = setup({ projection, run: async () => ({ status: 'deferred', captured: 0 }) });
    const failedRun = setup({ projection, run: async () => { throw new JournalContentionError(); } });

    expect((await deferredRun.owner.start()).terminal).toBe('deferred');
    expect((await failedRun.owner.start()).terminal).toBe('failed');
    expect(projection).not.toHaveBeenCalled();
  });

  it('cancels locally during projection without revoking the journal result', async () => {
    const entered = deferred<void>();
    const gate = deferred<void>();
    let cancelledAfter = false;
    const { owner, cancellation } = setup({
      projection: async control => {
        entered.resolve();
        await gate.promise;
        cancelledAfter = control.cancelled();
        return REPORT;
      },
    });
    const run = owner.start();
    await entered.promise;
    expect(owner.snapshot().phase).toBe('admitted');

    owner.cancel();
    gate.resolve();

    expect(await run).toMatchObject({ terminal: 'reconciled', reason: null });
    expect(cancelledAfter).toBe(true);
    expect(cancellation.cancel).not.toHaveBeenCalled();
  });

  it('is cancelled and awaited by disposal', async () => {
    const entered = deferred<void>();
    const gate = deferred<void>();
    let cancelledAfter = false;
    const { owner } = setup({
      projection: async control => {
        entered.resolve();
        await gate.promise;
        cancelledAfter = control.cancelled();
        return REPORT;
      },
    });
    void owner.start();
    await entered.promise;
    let disposed = false;
    const disposal = owner.dispose().then(() => { disposed = true; });
    await Promise.resolve();
    expect(disposed).toBe(false);

    gate.resolve();
    await disposal;
    expect(cancelledAfter).toBe(true);
  });

  it('runs the cover stage after the projection with the acquired provider and leaves the outcome alone', async () => {
    const projection = vi.fn<ForegroundProjection>(async () => REPORT);
    const covers = vi.fn<ForegroundCovers>(async () => undefined);
    const { owner } = setup({ projection, covers });

    const outcome = await owner.start();

    expect(covers).toHaveBeenCalledTimes(1);
    expect(covers.mock.calls[0][0]).toEqual(TICKET.provider);
    expect(projection.mock.invocationCallOrder[0]).toBeLessThan(covers.mock.invocationCallOrder[0]);
    expect(outcome).toMatchObject({ terminal: 'reconciled', journal: 'converged', materialization: REPORT });
  });

  it('runs the cover stage without a projection, and not for a run that did not converge', async () => {
    const covers = vi.fn<ForegroundCovers>(async () => undefined);
    await setup({ covers }).owner.start();
    expect(covers).toHaveBeenCalledTimes(1);

    const skipped = vi.fn<ForegroundCovers>(async () => undefined);
    await setup({ covers: skipped, run: async () => ({ status: 'deferred', captured: 0 }) }).owner.start();
    await setup({ covers: skipped, run: async () => { throw new JournalContentionError(); } }).owner.start();
    expect(skipped).not.toHaveBeenCalled();
  });

  it('keeps the outcome and the materialization report when the cover stage rejects', async () => {
    const { owner } = setup({
      projection: async () => REPORT,
      covers: async () => { throw new Error('cover'); },
    });
    expect(await owner.start()).toMatchObject({ terminal: 'reconciled', journal: 'converged', materialization: REPORT });
  });

  it('tells the cover stage when the run is cancelled', async () => {
    let seen: boolean | undefined;
    const entered = deferred<void>();
    const gate = deferred<void>();
    const { owner } = setup({
      covers: async (_provider, control) => {
        entered.resolve();
        await gate.promise;
        seen = control.cancelled();
      },
    });
    const run = owner.start();
    await entered.promise;
    owner.cancel();
    gate.resolve();
    const outcome = await run;
    expect(seen).toBe(true);
    expect(outcome.terminal).toBe('reconciled');
  });

  it('keeps the journal outcome when the projection rejects', async () => {
    const { owner } = setup({ projection: async () => { throw new Error('storage'); } });

    const outcome = await owner.start();

    expect(outcome).toMatchObject({ terminal: 'reconciled', journal: 'converged' });
    expect(outcome.materialization).toBeUndefined();
  });
});

describe('lost acquisition reply recovery', () => {
  it('retries once with the same correlation and consumes the recovered ticket once', async () => {
    const timedOut = { code: 'timed-out', message: 'fixed text' };
    let attempt = 0;
    const { owner, acquisition, cancellation, cycle } = setup({
      acquire: async () => {
        attempt += 1;
        if (attempt === 1) throw timedOut;
        return TICKET;
      },
    });

    const outcome = await owner.start();
    expect(outcome.terminal).toBe('reconciled');
    expect(acquisition.acquire.mock.calls.map(([id]) => id)).toEqual(['1', '1']);
    expect(cancellation.cancel).not.toHaveBeenCalled();
    expect(cycle).toHaveBeenCalledTimes(1);
  });

  it('retires an unresolvable correlation through cancel then finish', async () => {
    const failure = { code: 'timed-out', message: 'fixed text' };
    const { owner, acquisition, cancellation, finalization } = setup({
      acquire: async () => {
        throw failure;
      },
    });

    const outcome = await owner.start();
    expect(outcome.terminal).toBe('failed');
    expect(outcome.reason).toBe('timed-out');
    expect(acquisition.acquire.mock.calls.map(([id]) => id)).toEqual(['1', '1']);
    expect(cancellation.cancel).toHaveBeenCalledWith({ requestId: '1' });
    expect(finalization.finish).toHaveBeenCalledWith({ requestId: '1', terminal: 'failed' });
  });

  it('reuses an unresolved correlation on the next explicit action instead of a fresh ID', async () => {
    const failure = { code: 'timed-out', message: 'fixed text' };
    const { owner, acquisition, cancellation, finalization, nextRequestId } = setup({
      acquire: async () => {
        throw failure;
      },
    });
    cancellation.cancel.mockRejectedValue(new Error('cancel unavailable'));
    finalization.finish.mockRejectedValue(new Error('finish unavailable'));

    const first = await owner.start();
    expect(first.terminal).toBe('failed');
    expect(first.reason).toBe('timed-out');
    expect(nextRequestId).toHaveBeenCalledTimes(1);
    expect(finalization.finish).toHaveBeenCalledWith({ requestId: '1', terminal: 'failed' });

    const second = await owner.start();
    expect(second.terminal).toBe('failed');
    // Never release unresolved ownership into a second run nor guess a new handle.
    expect(acquisition.acquire.mock.calls.map(([id]) => id)).toEqual(['1', '1', '1', '1']);
    expect(nextRequestId).toHaveBeenCalledTimes(1);
  });

  it('uses a fresh correlation once an abandoned reservation is settled', async () => {
    const failure = { code: 'invalid-request', message: 'fixed text' };
    const { owner, acquisition, nextRequestId } = setup({
      acquire: async () => {
        throw failure;
      },
    });

    const first = await owner.start();
    expect(first.reason).toBe('invalid-request');
    expect(acquisition.acquire).toHaveBeenCalledTimes(2);
    expect(nextRequestId).toHaveBeenCalledTimes(1);

    acquisition.acquire.mockResolvedValue(TICKET);
    const second = await owner.start();
    expect(second.terminal).toBe('reconciled');
    expect(nextRequestId).toHaveBeenCalledTimes(2);
    expect(acquisition.acquire).toHaveBeenLastCalledWith('2');
  });
});

describe('purity', () => {
  it('declares only type-only platform ports and no removed transport identifier', () => {
    const source = readFileSync(new URL('./foreground-session.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/from '([^']+)'/g)].map(match => match[1]);
    expect(specifiers).toEqual([
      './coordinator',
      './engine',
      './materialization-contract',
      './provider-session',
      './foreground-status',
    ]);
    expect(source).toMatch(/^import type .* from '\.\/coordinator';$/m);
    expect(source).toMatch(/^import type .* from '\.\/engine';$/m);
    expect(source).toMatch(/^import type .* from '\.\/provider-session';$/m);
    expect(source).toMatch(/^import \{[^}]*STATUS_REASONS[^}]*\} from '\.\/foreground-status';$/m);
    expect(source).not.toMatch(/@tauri-apps|\bsvelte\b|\bsqlite\b|native-|publication-providers/);
    expect(source).not.toMatch(/\bwindow\.|\bdocument\./);
    expect(source).not.toContain(['Sync', 'Scope'].join(''));
    expect(source).not.toContain(['Sync', 'Session'].join(''));
  });
});
