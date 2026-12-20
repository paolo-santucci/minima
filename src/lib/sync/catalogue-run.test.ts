// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { CatalogueRun, type CataloguePhase } from './catalogue-run';
import type { ProviderSession } from './provider-session';
import type { QueueLibrary } from './remote-extraction-queue';
import type { DiscoveryReport, RemoteFileRow } from './remote-library';

const SESSION: ProviderSession = { kind: 'webdav', session: 1, destination: 'https://dav.example/books/' };

const report = (pendingExtraction: number): DiscoveryReport => ({
  status: 'complete', added: 0, changed: 0, removed: 0, pendingExtraction, rangeReads: false,
});

/** Files that download as non-ZIP bytes: each is read once and recorded `unsupported`. */
function fake(count: number) {
  const rows: RemoteFileRow[] = Array.from({ length: count }, (_, i) => ({
    path: 'f' + String(i).padStart(4, '0') + '.epub', revision: 'r1', size: 64, status: 'pending',
  }));
  const reads: string[] = [];
  const recorded: string[] = [];
  const library: QueueLibrary = {
    list: async (query) => ({
      ok: true,
      value: rows
        .filter((r) => r.status === query.status && (query.afterPath === undefined || r.path > query.afterPath))
        .slice(0, query.limit),
    }),
    readRange: async () => ({ ok: false, code: 'range-unsupported' }),
    download: async (file) => {
      reads.push(file.path);
      return { ok: true, value: { size: 64, sha256: '0'.repeat(64), bytes: new Uint8Array(64) } };
    },
    cancelDownload: async () => ({ ok: true, value: 'not-running' }),
    record: async (file) => {
      recorded.push(file.path);
      return { ok: true, value: null };
    },
  };
  return { library, reads, recorded };
}

function setup(count: number, overrides: Partial<QueueLibrary> = {}, reload: () => Promise<void> = async () => {}) {
  const fx = fake(count);
  const phases: CataloguePhase[] = [];
  let libraries = 0;
  let reloads = 0;
  const run = new CatalogueRun(
    {
      library: () => {
        libraries += 1;
        return { ...fx.library, ...overrides };
      },
      makeThumbnail: undefined,
      reloadShelf: () => {
        reloads += 1;
        return reload();
      },
    },
    (phase) => phases.push(phase),
  );
  return { fx, run, phases, libraries: () => libraries, reloads: () => reloads };
}

describe('CatalogueRun', () => {
  it('reads 200 of 250 unread files and says 50 are left', async () => {
    const t = setup(250);
    const summary = await t.run.start(SESSION, report(250));
    expect(t.fx.reads).toHaveLength(200);
    expect(summary.unread).toBe(50);
    expect(summary.queue).toMatchObject({ processed: 200, stoppedBy: 'cycle-limit' });
  });

  it('runs one queue for two starts, shows reading then idle and reloads once per recorded file', async () => {
    const t = setup(2);
    const first = t.run.start(SESSION, report(2));
    const second = t.run.start(SESSION, report(2));
    expect(second).toBe(first);
    await first;
    expect(t.libraries()).toBe(1);
    expect(t.fx.reads).toHaveLength(2);
    expect(t.reloads()).toBe(2);
    expect(t.phases).toEqual([
      { kind: 'reading', recorded: 0, total: 2 },
      { kind: 'reading', recorded: 1, total: 2 },
      { kind: 'reading', recorded: 2, total: 2 },
      { kind: 'idle' },
    ]);
  });

  it('starts a new run after the last one ended', async () => {
    const t = setup(1);
    await t.run.start(SESSION, report(1));
    await t.run.start(SESSION, report(1));
    expect(t.libraries()).toBe(2);
  });

  it('never shows a reading phase when nothing waits', async () => {
    const t = setup(0);
    expect(await t.run.start(SESSION, report(0))).toMatchObject({ unread: 0 });
    expect(t.phases).toEqual([{ kind: 'idle' }]);
  });

  it('counts a failed read as still unread', async () => {
    const t = setup(2, { download: async () => ({ ok: false, code: 'provider-request-failed' }) });
    expect((await t.run.start(SESSION, report(2))).unread).toBe(2);
  });

  it('cancel aborts, awaits the read in progress and records nothing later', async () => {
    let release = () => {};
    let started = () => {};
    const reading = new Promise<void>((resolve) => { started = resolve; });
    const t = setup(3, {
      download: () => new Promise((resolve) => {
        release = () => resolve({ ok: false, code: 'cancelled' });
        started();
      }),
    });
    const done = t.run.start(SESSION, report(3));
    await reading;
    let cancelled = false;
    const cancel = t.run.cancel().then(() => { cancelled = true; });
    await Promise.resolve();
    expect(cancelled).toBe(false);
    release();
    await cancel;
    expect((await done).queue).toMatchObject({ stoppedBy: 'aborted', deferred: 0 });
    expect(t.fx.recorded).toEqual([]);
    expect(t.phases.at(-1)).toEqual({ kind: 'idle' });
  });

  it('cancel with no run resolves', async () => {
    await expect(setup(0).run.cancel()).resolves.toBeUndefined();
  });

  it('ends idle without rejecting when the shelf reload fails', async () => {
    const t = setup(3, {}, () => Promise.reject(new Error('reload failed')));
    expect(await t.run.start(SESSION, report(3))).toEqual({ queue: null, unread: 2 });
    expect(t.fx.reads).toHaveLength(1);
    expect(t.phases.at(-1)).toEqual({ kind: 'idle' });
  });

  it('ends idle without rejecting when a read rejects', async () => {
    const t = setup(3, { download: () => Promise.reject(new Error('broken boundary')) });
    expect(await t.run.start(SESSION, report(3))).toEqual({ queue: null, unread: 3 });
    expect(t.phases.at(-1)).toEqual({ kind: 'idle' });
  });
});
