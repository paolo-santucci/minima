/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { downloadAdmission } from './download-admission';
import type { AcquiredRun } from './provider-session';

const session = { kind: 'webdav' as const, session: 1, destination: 'https://example.test/' };

function fixture(available = true) {
  const foreground = {
    acquire: vi.fn(async (requestId: string) => ({ requestId, runId: 'run', scope: 's', provider: session, lastSuccess: null }) as unknown as AcquiredRun),
    finish: vi.fn(async () => ({}) as never),
  };
  const admit = downloadAdmission({ isAvailable: () => available, nextRequestId: () => '7', foreground });
  return { admit, foreground };
}

describe('downloadAdmission', () => {
  it('reserves nothing while sync is unavailable', async () => {
    const { admit, foreground } = fixture(false);
    expect(await admit(new AbortController().signal)).toBe('sync-off');
    expect(foreground.acquire).not.toHaveBeenCalled();
  });

  it.each([[false, 'deferred'], [true, 'cancelled']])('releases the run (cancelled: %s) as %s', async (abort, terminal) => {
    const { admit, foreground } = fixture();
    const controller = new AbortController();
    const ticket = await admit(controller.signal);
    if (typeof ticket === 'string') throw new Error(ticket);
    expect(ticket.session).toEqual(session);
    if (abort) controller.abort();
    await ticket.release();
    expect(foreground.finish).toHaveBeenCalledWith({ runId: 'run', terminal });
  });

  it.each([['contention', 'admission-busy'], ['unapproved', 'sync-off']])('maps %s and retires the request', async (code, result) => {
    const { admit, foreground } = fixture();
    foreground.acquire.mockRejectedValueOnce({ code });
    expect(await admit(new AbortController().signal)).toBe(result);
    expect(foreground.finish).toHaveBeenCalledWith({ requestId: '7', terminal: 'failed' });
  });

  it('rejects any other refusal', async () => {
    const { admit, foreground } = fixture();
    foreground.acquire.mockRejectedValueOnce({ code: 'storage-error' });
    await expect(admit(new AbortController().signal)).rejects.toEqual({ code: 'storage-error' });
  });
});
