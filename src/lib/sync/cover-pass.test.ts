// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it, vi } from 'vitest';
import { MAX_CONSECUTIVE_FAILURES, MAX_COVER_DOWNLOADS, MAX_COVER_UPLOADS, runCoverPass, type CoverPassPorts } from './cover-pass';
import type { CoverDownload, CoverUpload, RemoteReply } from './remote-library';

const ok = <T,>(value: T): RemoteReply<T> => ({ ok: true, value });
const refused = { ok: false, code: 'provider-request-failed' } as const satisfies RemoteReply<never>;
const idle = { cancelled: () => false };
const ids = (count: number, prefix = 'b') => Array.from({ length: count }, (_, index) => `${prefix}${String(index).padStart(4, '0')}`);

function ports(overrides: Partial<CoverPassPorts> = {}): CoverPassPorts {
  return {
    held: async () => [],
    live: async () => [],
    upload: async () => ok<CoverUpload>('no-thumbnail'),
    download: async () => ok<CoverDownload>('held'),
    ...overrides,
  };
}

describe('cover pass', () => {
  it('does nothing without books and makes no call', async () => {
    const upload = vi.fn();
    const download = vi.fn();
    expect(await runCoverPass(ports({ upload, download }), idle)).toEqual({ uploaded: 0, stored: 0, errors: 0, stopped: null });
    expect(upload).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it('uploads every held book before any download, one at a time, and skips held books in the download loop', async () => {
    const events: string[] = [];
    let inFlight = 0;
    const step = async <T,>(label: string, value: T): Promise<RemoteReply<T>> => {
      expect(++inFlight).toBe(1);
      events.push(label);
      await Promise.resolve();
      inFlight--;
      return ok(value);
    };
    const report = await runCoverPass(ports({
      held: async () => ['a', 'b'],
      live: async () => ['a', 'c', 'd'],
      upload: id => step(`up:${id}`, 'uploaded' as CoverUpload),
      download: id => step(`down:${id}`, 'stored' as CoverDownload),
    }), idle);
    expect(events).toEqual(['up:a', 'up:b', 'down:c', 'down:d']);
    expect(report).toEqual({ uploaded: 2, stored: 2, errors: 0, stopped: null });
  });

  it('counts only the network-using download replies against the bound', async () => {
    const live = ids(MAX_COVER_DOWNLOADS + 150);
    const free = new Set(live.slice(0, 100));
    const download = vi.fn(async (id: string) => ok<CoverDownload>(free.has(id) ? 'not-due' : 'missing'));
    await runCoverPass(ports({ live: async () => live, download }), idle);
    expect(download).toHaveBeenCalledTimes(100 + MAX_COVER_DOWNLOADS);
  });

  it('counts stored and invalid replies as network use too', async () => {
    const live = ids(MAX_COVER_DOWNLOADS + 10);
    const download = vi.fn(async (id: string) => ok<CoverDownload>(live.indexOf(id) % 2 ? 'invalid' : 'stored'));
    const report = await runCoverPass(ports({ live: async () => live, download }), idle);
    expect(download).toHaveBeenCalledTimes(MAX_COVER_DOWNLOADS);
    expect(report.stored).toBe(MAX_COVER_DOWNLOADS / 2);
  });

  it('counts a refusal, a rejection and an upload failure and still visits every book', async () => {
    const download = vi.fn(async (id: string): Promise<RemoteReply<CoverDownload>> => {
      if (id === 'x') return refused;
      if (id === 'y') throw new Error('boom');
      return ok('stored');
    });
    const upload = vi.fn(async (id: string): Promise<RemoteReply<CoverUpload>> => {
      if (id === 'h1') throw new Error('boom');
      return id === 'h2' ? refused : ok('uploaded');
    });
    const report = await runCoverPass(ports({
      held: async () => ['h1', 'h2', 'h3'], live: async () => ['x', 'y', 'z'], upload, download,
    }), idle);
    expect(upload).toHaveBeenCalledTimes(3);
    expect(download).toHaveBeenCalledTimes(3);
    expect(report).toEqual({ uploaded: 1, stored: 1, errors: 4, stopped: null });
  });

  it('counts a failed listing once and transfers nothing', async () => {
    const upload = vi.fn();
    const report = await runCoverPass(ports({ live: async () => { throw new Error('journal'); }, held: async () => ['a'], upload }), idle);
    expect(report).toEqual({ uploaded: 0, stored: 0, errors: 1, stopped: null });
    expect(upload).not.toHaveBeenCalled();
  });

  it('stops both loops at the first systemic refusal and reports its code', async () => {
    const upload = vi.fn(async (): Promise<RemoteReply<CoverUpload>> => ({ ok: false, code: 'offline' }));
    const download = vi.fn(async () => ok<CoverDownload>('stored'));
    const report = await runCoverPass(ports({ held: async () => ['a', 'b'], live: async () => ['c'], upload, download }), idle);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(download).not.toHaveBeenCalled();
    expect(report).toEqual({ uploaded: 0, stored: 0, errors: 1, stopped: 'offline' });
  });

  it('stops the download loop at a systemic refusal', async () => {
    const download = vi.fn(async (): Promise<RemoteReply<CoverDownload>> => ({ ok: false, code: 'reauthorization-required' }));
    const report = await runCoverPass(ports({ live: async () => ['c', 'd'], download }), idle);
    expect(download).toHaveBeenCalledTimes(1);
    expect(report.stopped).toBe('reauthorization-required');
  });

  it('keeps going after provider-request-failed, which belongs to one book', async () => {
    const upload = vi.fn(async (id: string): Promise<RemoteReply<CoverUpload>> =>
      id === 'a' ? { ok: false, code: 'provider-request-failed' } : ok('uploaded'));
    const download = vi.fn(async () => ok<CoverDownload>('stored'));
    const report = await runCoverPass(ports({ held: async () => ['a', 'b'], live: async () => ['c'], upload, download }), idle);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(download).toHaveBeenCalledTimes(1);
    expect(report).toEqual({ uploaded: 1, stored: 1, errors: 1, stopped: null });
  });

  it('stops after five failed calls in a row, counted across both loops', async () => {
    const upload = vi.fn(async (id: string): Promise<RemoteReply<CoverUpload>> => {
      if (id === 'h2') throw new Error('boom');
      return refused;
    });
    const download = vi.fn(async () => refused);
    const report = await runCoverPass(ports({ held: async () => ['h1', 'h2', 'h3'], live: async () => ids(10), upload, download }), idle);
    expect(upload).toHaveBeenCalledTimes(3);
    expect(download).toHaveBeenCalledTimes(MAX_CONSECUTIVE_FAILURES - 3);
    expect(report).toEqual({ uploaded: 0, stored: 0, errors: MAX_CONSECUTIVE_FAILURES, stopped: 'failures' });
  });

  it('resets the failure run on any answer, even one that used no network', async () => {
    let calls = 0;
    const download = vi.fn(async (): Promise<RemoteReply<CoverDownload>> =>
      ++calls % MAX_CONSECUTIVE_FAILURES === 0 ? ok('not-due') : refused);
    const report = await runCoverPass(ports({ live: async () => ids(20), download }), idle);
    expect(download).toHaveBeenCalledTimes(20);
    expect(report.stopped).toBeNull();
  });

  it('caps the uploads that used the network, counting uploaded and present but not no-thumbnail', async () => {
    const held = ids(MAX_COVER_UPLOADS + 50, 'h');
    const free = new Set(held.slice(0, 30));
    const upload = vi.fn(async (id: string) => ok<CoverUpload>(free.has(id) ? 'no-thumbnail' : held.indexOf(id) % 2 ? 'present' : 'uploaded'));
    const download = vi.fn(async () => ok<CoverDownload>('stored'));
    const report = await runCoverPass(ports({ held: async () => held, live: async () => ['x'], upload, download }), idle);
    expect(upload).toHaveBeenCalledTimes(30 + MAX_COVER_UPLOADS);
    expect(report.uploaded).toBeGreaterThan(0);
    expect(report.uploaded).toBeLessThan(MAX_COVER_UPLOADS);
    // The upload cap ends only the upload loop: downloads still run.
    expect(download).toHaveBeenCalledTimes(1);
  });

  it('stops at the next book once cancelled, in either loop', async () => {
    let cancelled = false;
    const upload = vi.fn(async () => { cancelled = true; return ok<CoverUpload>('uploaded'); });
    const download = vi.fn(async () => ok<CoverDownload>('stored'));
    const report = await runCoverPass(
      ports({ held: async () => ['a', 'b'], live: async () => ['c'], upload, download }),
      { cancelled: () => cancelled },
    );
    expect(upload).toHaveBeenCalledTimes(1);
    expect(download).not.toHaveBeenCalled();
    expect(report).toEqual({ uploaded: 1, stored: 0, errors: 0, stopped: null });

    cancelled = false;
    const second = vi.fn(async () => { cancelled = true; return ok<CoverDownload>('stored'); });
    await runCoverPass(ports({ live: async () => ['c', 'd'], download: second }), { cancelled: () => cancelled });
    expect(second).toHaveBeenCalledTimes(1);
  });
});
