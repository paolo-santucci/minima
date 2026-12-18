/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { MAX_BACKFILL_CALLS, backfillUntilDone, decodeBackfillReport, type BackfillReport } from './catalog-backfill';

const report = (updated: number, remaining: number, failed = 0): BackfillReport => ({ updated, remaining, failed });

function script(...reports: BackfillReport[]) {
  const calls: number[] = [];
  const step = async () => {
    calls.push(calls.length);
    const next = reports[calls.length - 1];
    if (next === undefined) throw new Error('unexpected extra call');
    return next;
  };
  return { step, calls };
}

describe('decodeBackfillReport', () => {
  it('accepts the three non-negative integer counts and drops anything else', () => {
    expect(decodeBackfillReport({ updated: 1, remaining: 2, failed: 3, extra: 'x' })).toEqual(report(1, 2, 3));
  });

  it.each([
    null,
    undefined,
    [],
    'x',
    {},
    { updated: 1, remaining: 2 },
    { updated: -1, remaining: 0, failed: 0 },
    { updated: 1.5, remaining: 0, failed: 0 },
    { updated: '1', remaining: 0, failed: 0 },
    { updated: Number.MAX_SAFE_INTEGER + 1, remaining: 0, failed: 0 },
  ])('refuses %j', value => {
    expect(decodeBackfillReport(value)).toBeNull();
  });
});

describe('backfillUntilDone cancellation', () => {
  it('makes no call when already cancelled', async () => {
    const { step, calls } = script(report(1, 1));
    expect(await backfillUntilDone(step, () => true)).toEqual(report(0, 0, 0));
    expect(calls).toHaveLength(0);
  });

  it('stops after the call in flight when cancelled meanwhile, keeping its totals', async () => {
    const { step, calls } = script(report(8, 10), report(8, 2));
    let cancelled = false;
    const result = await backfillUntilDone(async () => {
      const next = await step();
      cancelled = true;
      return next;
    }, () => cancelled);
    expect(result).toEqual(report(8, 10));
    expect(calls).toHaveLength(1);
  });
});

describe('backfillUntilDone', () => {
  it('loops until nothing remains and sums what each call handled', async () => {
    const { step, calls } = script(report(8, 10, 0), report(7, 2, 1), report(2, 0, 0));
    expect(await backfillUntilDone(step)).toEqual(report(17, 0, 1));
    expect(calls).toHaveLength(3);
  });

  it('stops after one call when nothing remains', async () => {
    const { step, calls } = script(report(0, 0, 0));
    expect(await backfillUntilDone(step)).toEqual(report(0, 0, 0));
    expect(calls).toHaveLength(1);
  });

  it('stops when a call makes no progress even though books remain (all leased)', async () => {
    const { step, calls } = script(report(3, 2, 0), report(0, 2, 0));
    expect(await backfillUntilDone(step)).toEqual(report(3, 2, 0));
    expect(calls).toHaveLength(2);
  });

  it('counts a failed-only call as progress, since the book will not be retried', async () => {
    const { step, calls } = script(report(0, 1, 1), report(0, 0, 1));
    expect(await backfillUntilDone(step)).toEqual(report(0, 0, 2));
    expect(calls).toHaveLength(2);
  });

  it('awaits each call before issuing the next', async () => {
    const order: string[] = [];
    let release: (() => void) | undefined;
    const first = new Promise<void>(resolve => { release = resolve; });
    let calls = 0;
    const run = backfillUntilDone(async () => {
      calls += 1;
      order.push('start ' + calls);
      if (calls === 1) await first;
      order.push('end ' + calls);
      return calls === 1 ? report(1, 1) : report(1, 0);
    });
    await Promise.resolve();
    expect(order).toEqual(['start 1']);
    release?.();
    await run;
    expect(order).toEqual(['start 1', 'end 1', 'start 2', 'end 2']);
  });

  it('propagates a rejection instead of swallowing it, and stops', async () => {
    let calls = 0;
    const run = backfillUntilDone(async () => {
      calls += 1;
      if (calls === 2) throw new Error('storage-error');
      return report(1, 5);
    });
    await expect(run).rejects.toThrow('storage-error');
    expect(calls).toBe(2);
  });

  it('is bounded even if the native side keeps reporting progress', async () => {
    let calls = 0;
    const total = await backfillUntilDone(async () => {
      calls += 1;
      return report(1, 1);
    });
    expect(calls).toBe(MAX_BACKFILL_CALLS);
    expect(total).toEqual(report(MAX_BACKFILL_CALLS, 1));
  });
});
