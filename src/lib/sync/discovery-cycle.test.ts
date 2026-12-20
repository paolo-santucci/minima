/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';

import type { CaptureControl, SyncCoordinator, SyncCycle } from './coordinator';
import { discoveringCycle } from './discovery-cycle';
import { SYNC_ERROR_CODES, type ProviderSession } from './provider-session';
import type { DiscoveryReport, RemoteLibraryPort } from './remote-library';

const SESSION: ProviderSession = { kind: 'webdav', session: 3, destination: 'https://dav.example.test/books' };
const REPORT: DiscoveryReport = { status: 'complete', added: 1, changed: 0, removed: 0, pendingExtraction: 1 };
const RECONCILED: SyncCycle = { status: 'reconciled', captured: 0, result: { attempts: 1, uploaded: false, operationCount: 0 } };
const CONTROL: CaptureControl = { checkpoint: () => {}, onCapture: () => {} };

function setup(options: {
  discover?: RemoteLibraryPort['discover'];
  run?: SyncCoordinator['run'];
  journal?: () => Promise<never>;
} = {}) {
  const calls: string[] = [];
  const discover = vi.fn(async () => {
    calls.push('discover');
    return options.discover ? options.discover() : { ok: true as const, value: REPORT };
  });
  const run = vi.fn(async (control?: CaptureControl) => {
    calls.push('coordinator');
    return options.run ? options.run(control) : RECONCILED;
  });
  const journal = vi.fn(async () => {
    calls.push('fallback');
    if (options.journal) return options.journal();
    return { version: 2 as const, operations: [] };
  });
  const cycle = discoveringCycle({
    provider: SESSION,
    remote: { discover },
    coordinator: { run },
    fallback: {
      journal,
      policy: { held: async () => new Set<string>(), classify: async () => new Map(), confirm: async () => {} },
      transfer: { ensureRemote: vi.fn(), admitCopy: () => true },
    },
  });
  return { cycle, calls, discover, run, journal };
}

describe('discoveringCycle', () => {
  it('lists, then runs the journal cycle, then the source fallback', async () => {
    const { cycle, calls } = setup();
    const result = await cycle.run(CONTROL);
    expect(calls).toEqual(['discover', 'coordinator', 'fallback']);
    expect(result).toMatchObject({
      ...RECONCILED,
      discovery: { kind: 'listed', session: SESSION, report: REPORT, fallback: { uploaded: 0, failed: 0, remaining: 0 } },
    });
  });

  it.each(SYNC_ERROR_CODES)('keeps the journal cycle when the listing fails with %s', async (code) => {
    const { cycle, journal, run } = setup({ discover: async () => ({ ok: false, code }) });
    const result = await cycle.run(CONTROL);
    expect(result).toEqual({ ...RECONCILED, discovery: { kind: 'not-listed', code } });
    expect(run).toHaveBeenCalledWith(CONTROL);
    expect(journal).not.toHaveBeenCalled();
  });

  it('treats a rejected listing as not listed', async () => {
    const { cycle } = setup({ discover: async () => { throw new Error('secret /path'); } });
    await expect(cycle.run(CONTROL)).resolves.toEqual({
      ...RECONCILED,
      discovery: { kind: 'not-listed', code: 'provider-request-failed' },
    });
  });

  it('fails when the journal cycle fails, without a fallback', async () => {
    const failure = new Error('journal');
    const { cycle, journal } = setup({ run: async () => { throw failure; } });
    await expect(cycle.run(CONTROL)).rejects.toBe(failure);
    expect(journal).not.toHaveBeenCalled();
  });

  it('keeps the published journal cycle when the fallback cannot read its inputs', async () => {
    const { cycle } = setup({ journal: async () => { throw new Error('storage'); } });
    const result = await cycle.run(CONTROL);
    expect(result).toMatchObject({ status: 'reconciled', discovery: { kind: 'listed', fallback: null } });
  });

  it('does not upload for a deferred capture', async () => {
    const { cycle, journal } = setup({ run: async () => ({ status: 'deferred', captured: 1 }) });
    const result = await cycle.run(CONTROL);
    expect(result.discovery).toMatchObject({ kind: 'listed', fallback: { skipped: 'not-reconciled' } });
    expect(journal).not.toHaveBeenCalled();
  });

  it('starts no listing once cancellation is requested', async () => {
    const { cycle, discover } = setup();
    const signal = new Error('cancelled');
    await expect(cycle.run({ ...CONTROL, checkpoint: () => { throw signal; } })).rejects.toBe(signal);
    expect(discover).not.toHaveBeenCalled();
  });
});
