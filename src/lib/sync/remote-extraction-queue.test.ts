// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { buildEpub, png } from '../remote-extraction-fixtures';
import { MAX_FILES_PER_CYCLE, runExtractionQueue, type QueueLibrary } from './remote-extraction-queue';
import type { DownloadOptions, RemoteFileRow, RemoteFileStatus, Recording, RemoteReply, RemoteFileKey } from './remote-library';
import type { SyncErrorCode } from './provider-session';

interface Book {
  row: RemoteFileRow;
  bytes: Uint8Array;
}

interface Fake {
  library: QueueLibrary;
  /** Every call in order: 'list', 'range', 'download' or 'record', with its file. */
  log: string[];
  recorded: Map<string, Recording>;
  maxInFlight: () => number;
  listPages: () => number;
  /** Overrides, consulted per call. */
  rangeRefusal?: (path: string) => SyncErrorCode | undefined;
  downloadRefusal?: (path: string) => SyncErrorCode | undefined;
  recordRefusal?: (path: string, status: string) => SyncErrorCode | undefined;
  /** Runs after each recording, with the number recorded so far. */
  afterRecord?: (count: number) => void;
  throwOnRange?: (path: string) => Error | undefined;
}

function row(path: string, status: RemoteFileStatus, size: number, revision = 'r1'): RemoteFileRow {
  return { path, revision, size, status };
}

function book(path: string, status: RemoteFileStatus = 'pending', extra: Parameters<typeof buildEpub>[0] = {}): Book {
  const bytes = buildEpub({ title: path, ...extra });
  return { row: row(path, status, bytes.length), bytes };
}

/** A library whose listing is sorted by path and filtered by status, like the native one. */
function fake(books: Book[]): Fake {
  const log: string[] = [];
  const recorded = new Map<string, Recording>();
  let inFlight = 0;
  let peak = 0;
  let pages = 0;
  /** Marks a call as running for a tick, so two overlapping calls would show in the peak. */
  async function exclusive<T>(work: () => T): Promise<T> {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await Promise.resolve();
    await Promise.resolve();
    try {
      return work();
    } finally {
      inFlight -= 1;
    }
  }
  const byPath = new Map(books.map((b) => [b.row.path, b]));
  const library: QueueLibrary = {
    list: (query) =>
      exclusive((): RemoteReply<RemoteFileRow[]> => {
        pages += 1;
        log.push('list:' + query.status + ':' + (query.afterPath ?? ''));
        const rows = books
          .map((b) => b.row)
          .filter((r) => r.status === query.status && (query.afterPath === undefined || r.path > query.afterPath))
          .sort((a, b) => (a.path < b.path ? -1 : 1))
          .slice(0, query.limit ?? 50);
        return { ok: true, value: rows };
      }),
    readRange: (file: RemoteFileKey, offset, length) =>
      exclusive((): RemoteReply<never> | RemoteReply<{ status: 'partial'; bytes: Uint8Array; totalSize: number }> => {
        log.push('range:' + file.path);
        const thrown = f.throwOnRange?.(file.path);
        if (thrown) throw thrown;
        const code = f.rangeRefusal?.(file.path);
        if (code) return { ok: false, code };
        const bytes = byPath.get(file.path)?.bytes ?? new Uint8Array(0);
        return { ok: true, value: { status: 'partial', bytes: bytes.slice(offset, offset + length), totalSize: bytes.length } };
      }),
    download: (file) =>
      exclusive((): RemoteReply<{ size: number; sha256: string; bytes: Uint8Array }> => {
        log.push('download:' + file.path);
        const code = f.downloadRefusal?.(file.path);
        if (code) return { ok: false, code };
        const bytes = byPath.get(file.path)?.bytes ?? new Uint8Array(0);
        return { ok: true, value: { size: bytes.length, sha256: '0'.repeat(64), bytes: bytes.slice() } };
      }),
    cancelDownload: async (transfer) => {
      log.push('cancel:' + transfer);
      return { ok: true, value: 'cancelling' };
    },
    record: (file, recording) =>
      exclusive((): RemoteReply<null> => {
        log.push('record:' + file.path + ':' + recording.status);
        const code = f.recordRefusal?.(file.path, recording.status);
        if (code) return { ok: false, code };
        recorded.set(file.path, recording);
        f.afterRecord?.(recorded.size);
        return { ok: true, value: null };
      }),
  };
  const f: Fake = { library, log, recorded, maxInFlight: () => peak, listPages: () => pages };
  return f;
}

const live = () => ({ rangeReads: undefined, signal: new AbortController().signal });

describe('extraction queue', () => {
  it('serves pending rows by path, then failed rows, and persists each result', async () => {
    const fx = fake([book('b.epub'), book('a.epub'), book('z.epub', 'failed'), book('c.epub', 'ready'), book('n.epub', 'unsupported')]);

    const summary = await runExtractionQueue(fx.library, live());

    expect(summary).toEqual({ processed: 3, ready: 3, unsupported: 0, failed: 0, skipped: 0, rejectedByNative: 0, deferred: 0 });
    expect([...fx.recorded.keys()]).toEqual(['a.epub', 'b.epub', 'z.epub']);
    expect(fx.recorded.get('a.epub')).toMatchObject({ status: 'ready', metadata: { title: 'a.epub' } });
    expect(fx.log.filter((l) => l.startsWith('record'))).toEqual(['record:a.epub:ready', 'record:b.epub:ready', 'record:z.epub:ready']);
  });

  it('persists a thumbnail with a ready result', async () => {
    const fx = fake([book('a.epub', 'pending', { cover: png(10) })]);
    await runExtractionQueue(fx.library, live());
    expect(fx.recorded.get('a.epub')).toMatchObject({ status: 'ready', thumbnail: { mime: 'image/png' } });
  });

  it('records unsupported and failed results without metadata and counts them', async () => {
    const fx = fake([book('a.epub', 'pending', { extra: { 'META-INF/rights.xml': new Uint8Array([60, 120, 47, 62]) } }), book('b.epub'), book('c.epub')]);
    fx.rangeRefusal = (path) => (path === 'c.epub' ? 'provider-request-failed' : undefined);

    const summary = await runExtractionQueue(fx.library, live());

    expect(summary).toEqual({ processed: 3, ready: 1, unsupported: 1, failed: 1, skipped: 0, rejectedByNative: 0, deferred: 0 });
    expect(fx.recorded.get('a.epub')).toEqual({ status: 'unsupported' });
    expect(fx.recorded.get('c.epub')).toEqual({ status: 'failed' });
  });

  it('passes the probed range support through: no range reads when it is false', async () => {
    const fx = fake([book('a.epub')]);
    await runExtractionQueue(fx.library, { ...live(), rangeReads: false });
    expect(fx.log.filter((l) => l.startsWith('range'))).toEqual([]);
    expect(fx.log).toContain('download:a.epub');
  });

  it('ignores rows without a revision', async () => {
    const fx = fake([{ ...book('a.epub'), row: row('a.epub', 'pending', 10, '') }]);
    expect(await runExtractionQueue(fx.library, live())).toMatchObject({ processed: 0 });
    expect(fx.log.some((l) => l.startsWith('range'))).toBe(false);
  });

  it('handles one file at a time: no two port calls ever overlap', async () => {
    const fx = fake([book('a.epub', 'pending', { cover: png(10), navPages: 2 }), book('b.epub'), book('c.epub')]);
    await runExtractionQueue(fx.library, { ...live(), rangeReads: false });
    await runExtractionQueue(fx.library, live());
    expect(fx.maxInFlight()).toBe(1);
  });
});

describe('cycle limit', () => {
  /** Rows of size 0 are unsupported without any read, so a large listing stays cheap. */
  const empties = (count: number) => Array.from({ length: count }, (_, i) => ({ row: row('f' + String(i).padStart(4, '0') + '.epub', 'pending', 0), bytes: new Uint8Array(0) }));

  it('handles at most 200 files and says it stopped at the limit', async () => {
    const fx = fake(empties(450));
    const summary = await runExtractionQueue(fx.library, live());
    expect(summary).toEqual({ processed: MAX_FILES_PER_CYCLE, ready: 0, unsupported: 200, failed: 0, skipped: 0, rejectedByNative: 0, deferred: 0, stoppedBy: 'cycle-limit' });
    expect(fx.recorded.size).toBe(200);
    // Bounded listing: two pages of 200 are enough to learn there is more.
    expect(fx.listPages()).toBe(2);
  });

  it('is not at the limit with exactly 200 files', async () => {
    const fx = fake(empties(200));
    const summary = await runExtractionQueue(fx.library, live());
    expect(summary.processed).toBe(200);
    expect(summary.stoppedBy).toBeUndefined();
  });

  it('is at the limit with 201', async () => {
    const fx = fake(empties(201));
    expect((await runExtractionQueue(fx.library, live())).stoppedBy).toBe('cycle-limit');
  });
});

describe('per-file outcomes', () => {
  it.each(['revision-changed', 'remote-file-gone'] as const)('skips a file refused with %s and carries on', async (code) => {
    const fx = fake([book('a.epub'), book('b.epub')]);
    fx.rangeRefusal = (path) => (path === 'a.epub' ? code : undefined);
    const summary = await runExtractionQueue(fx.library, live());
    expect(summary).toEqual({ processed: 1, ready: 1, unsupported: 0, failed: 0, skipped: 1, rejectedByNative: 0, deferred: 0 });
    expect(fx.recorded.has('a.epub')).toBe(false);
  });

  it.each(['revision-changed', 'invalid-remote-path'] as const)('skips a file whose recording is refused with %s', async (code) => {
    const fx = fake([book('a.epub'), book('b.epub')]);
    fx.recordRefusal = (path) => (path === 'a.epub' ? code : undefined);
    expect(await runExtractionQueue(fx.library, live())).toEqual({ processed: 1, ready: 1, unsupported: 0, failed: 0, skipped: 1, rejectedByNative: 0, deferred: 0 });
  });

  it('records a book as unsupported, once, when native refuses its ready result as invalid', async () => {
    const fx = fake([book('a.epub'), book('b.epub')]);
    fx.recordRefusal = (path, status) => (path === 'a.epub' && status === 'ready' ? 'invalid-request' : undefined);
    const summary = await runExtractionQueue(fx.library, live());
    expect(summary).toEqual({ processed: 2, ready: 1, unsupported: 1, failed: 0, skipped: 0, rejectedByNative: 0, deferred: 0 });
    expect(fx.recorded.get('a.epub')).toEqual({ status: 'unsupported' });
    expect(fx.log.filter((l) => l.startsWith('record:a.epub'))).toEqual(['record:a.epub:ready', 'record:a.epub:unsupported']);
  });

  it('skips and counts a book native refuses even as unsupported, and does not try a third time', async () => {
    const fx = fake([book('a.epub'), book('b.epub')]);
    fx.recordRefusal = (path) => (path === 'a.epub' ? 'invalid-request' : undefined);
    const summary = await runExtractionQueue(fx.library, live());
    expect(summary).toEqual({ processed: 1, ready: 1, unsupported: 0, failed: 0, skipped: 1, rejectedByNative: 1, deferred: 0 });
    expect(fx.log.filter((l) => l.startsWith('record:a.epub'))).toHaveLength(2);
  });

  it('skips a file whose unsupported or failed recording is refused as invalid, without a counter', async () => {
    const fx = fake([book('a.epub', 'pending', { extra: { 'META-INF/rights.xml': new Uint8Array([60, 120, 47, 62]) } })]);
    fx.recordRefusal = () => 'invalid-request';
    expect(await runExtractionQueue(fx.library, live())).toMatchObject({ skipped: 1, rejectedByNative: 0, deferred: 0 });
    expect(fx.log.filter((l) => l.startsWith('record'))).toHaveLength(1);
  });
});

describe('run-level stops', () => {
  it('stops the whole run on a lost authorization and records nothing for that file', async () => {
    const fx = fake([book('a.epub'), book('b.epub'), book('c.epub')]);
    fx.rangeRefusal = (path) => (path === 'b.epub' ? 'reauthorization-required' : undefined);
    const summary = await runExtractionQueue(fx.library, live());
    expect(summary).toEqual({ processed: 1, ready: 1, unsupported: 0, failed: 0, skipped: 0, rejectedByNative: 0, deferred: 0, stoppedBy: 'reauthorization-required' });
    expect([...fx.recorded.keys()]).toEqual(['a.epub']);
    expect(fx.log.some((l) => l.endsWith('c.epub'))).toBe(false);
  });

  it('stops when the session ended, at the read or at the recording', async () => {
    const atRead = fake([book('a.epub'), book('b.epub')]);
    atRead.rangeRefusal = () => 'stale-session';
    expect((await runExtractionQueue(atRead.library, live())).stoppedBy).toBe('session-ended');

    const atRecord = fake([book('a.epub'), book('b.epub')]);
    atRecord.recordRefusal = () => 'stale-session';
    expect(await runExtractionQueue(atRecord.library, live())).toMatchObject({ processed: 0, stoppedBy: 'session-ended' });
    expect(atRecord.log.filter((l) => l.startsWith('record'))).toHaveLength(1);
  });

  it('propagates an unexpected rejection of a port and keeps what was already recorded', async () => {
    const fx = fake([book('a.epub'), book('b.epub')]);
    fx.throwOnRange = (path) => (path === 'b.epub' ? new Error('broken boundary') : undefined);
    await expect(runExtractionQueue(fx.library, live())).rejects.toThrow('broken boundary');
    expect([...fx.recorded.keys()]).toEqual(['a.epub']);
  });

  it('throws the native code of a recording refused for any other reason', async () => {
    const fx = fake([book('a.epub'), book('b.epub')]);
    fx.recordRefusal = () => 'storage-error';
    await expect(runExtractionQueue(fx.library, live())).rejects.toMatchObject({ code: 'storage-error' });
    expect(fx.log.filter((l) => l.startsWith('record'))).toHaveLength(1);
  });

  it('throws when the listing is refused', async () => {
    const fx = fake([book('a.epub')]);
    fx.library.list = async () => ({ ok: false, code: 'storage-error' });
    await expect(runExtractionQueue(fx.library, live())).rejects.toMatchObject({ code: 'storage-error' });
  });
});

describe('deferral', () => {
  it.each(['contention', 'cancelled'] as const)('defers a file whose download ends %s, reads the next one and records nothing for it', async (code) => {
    const fx = fake([book('a.epub'), book('b.epub'), book('c.epub')]);
    fx.downloadRefusal = (path) => (path === 'b.epub' ? code : undefined);
    const summary = await runExtractionQueue(fx.library, { ...live(), rangeReads: false });
    expect(summary).toEqual({ processed: 2, ready: 2, unsupported: 0, failed: 0, skipped: 0, rejectedByNative: 0, deferred: 1 });
    expect([...fx.recorded.keys()]).toEqual(['a.epub', 'c.epub']);
    expect(fx.log.filter((l) => l === 'download:b.epub')).toHaveLength(1);
  });

  it('asks for the whole download as an extraction under a transfer id native accepts, one per file', async () => {
    const fx = fake([book('a.epub'), book('b.epub')]);
    const sent: (DownloadOptions | undefined)[] = [];
    const download = fx.library.download;
    fx.library.download = (file, maxBytes, options) => {
      sent.push(options);
      return download(file, maxBytes);
    };
    await runExtractionQueue(fx.library, { ...live(), rangeReads: false });
    expect(sent.map((o) => o?.purpose)).toEqual(['extraction', 'extraction']);
    for (const options of sent) expect(options?.transfer).toMatch(/^[A-Za-z0-9-]{8,64}$/);
    expect(sent[0]?.transfer).not.toBe(sent[1]?.transfer);
  });
});

/** A download that stays in flight until the test settles it, like a slow native transfer. */
function heldDownload(fx: Fake) {
  const held = { transfer: undefined as string | undefined, settle: (_reply: Awaited<ReturnType<QueueLibrary['download']>>) => {} };
  const started = new Promise<void>((resolve) => {
    fx.library.download = (_file, _maxBytes, options) =>
      new Promise((settle) => {
        held.transfer = options?.transfer;
        held.settle = settle;
        resolve();
      });
  });
  return { held, started };
}

describe('cancelling the transfer in flight (EC-24)', () => {
  const cancels = (fx: Fake) => fx.log.filter((l) => l.startsWith('cancel:'));

  it('cancels its own download by id when the run is aborted, and stops', async () => {
    const fx = fake([book('a.epub'), book('b.epub')]);
    const { held, started } = heldDownload(fx);
    const controller = new AbortController();
    const running = runExtractionQueue(fx.library, { rangeReads: false, signal: controller.signal });
    await started;

    controller.abort();
    expect(cancels(fx)).toEqual(['cancel:' + held.transfer]);
    held.settle({ ok: false, code: 'cancelled' });

    expect(await running).toMatchObject({ processed: 0, deferred: 0, stoppedBy: 'aborted' });
    expect(fx.recorded.size).toBe(0);
  });

  it('records nothing for a download that completed although the run was aborted', async () => {
    const one = book('a.epub');
    const fx = fake([one]);
    const { held, started } = heldDownload(fx);
    const controller = new AbortController();
    const running = runExtractionQueue(fx.library, { rangeReads: false, signal: controller.signal });
    await started;

    controller.abort();
    held.settle({ ok: true, value: { size: one.bytes.length, sha256: '0'.repeat(64), bytes: one.bytes.slice() } });

    expect(await running).toMatchObject({ processed: 0, stoppedBy: 'aborted' });
    expect(fx.recorded.size).toBe(0);
  });

  it('waits for the cancel request and survives its rejection', async () => {
    const fx = fake([book('a.epub')]);
    const { held, started } = heldDownload(fx);
    let failCancel = (_error: Error) => {};
    fx.library.cancelDownload = () => new Promise((_resolve, reject) => { failCancel = reject; });
    const controller = new AbortController();
    let ended = false;
    const running = runExtractionQueue(fx.library, { rangeReads: false, signal: controller.signal }).finally(() => { ended = true; });
    await started;

    controller.abort();
    held.settle({ ok: false, code: 'cancelled' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ended).toBe(false);
    failCancel(new Error('cancel refused'));

    expect((await running).stoppedBy).toBe('aborted');
  });

  it('sends no cancel for a transfer that has already ended, nor for a file pre-empted by a tapped open', async () => {
    const fx = fake([book('a.epub'), book('b.epub')]);
    fx.downloadRefusal = (path) => (path === 'b.epub' ? 'cancelled' : undefined);
    const controller = new AbortController();
    fx.afterRecord = () => controller.abort();
    await runExtractionQueue(fx.library, { rangeReads: false, signal: controller.signal });
    const later = new AbortController();
    await runExtractionQueue(fx.library, { rangeReads: false, signal: later.signal });
    later.abort();
    expect(cancels(fx)).toEqual([]);
  });
});

describe('progress', () => {
  it('reports the waiting count once, then each recorded result, awaiting it before the next file', async () => {
    const fx = fake([book('a.epub'), book('b.epub')]);
    fx.rangeRefusal = (path) => (path === 'b.epub' ? 'provider-request-failed' : undefined);
    const seen: string[] = [];
    await runExtractionQueue(fx.library, {
      ...live(),
      onCollected: (total) => seen.push('collected:' + total),
      onRecorded: async (status) => {
        await Promise.resolve();
        seen.push('recorded:' + status + ':' + fx.log.filter((l) => l.startsWith('range:b')).length);
      },
    });
    expect(seen).toEqual(['collected:2', 'recorded:ready:0', 'recorded:failed:1']);
  });

  it('does not report a file that was not recorded', async () => {
    const fx = fake([book('a.epub')]);
    fx.rangeRefusal = () => 'revision-changed';
    let recorded = 0;
    await runExtractionQueue(fx.library, { ...live(), onRecorded: () => { recorded += 1; } });
    expect(recorded).toBe(0);
  });
});

describe('connection and session codes', () => {
  it('stops on offline at the first file and rewrites none of 200 pending rows as failed', async () => {
    const books = Array.from({ length: 200 }, (_, i) => book('f' + String(i).padStart(3, '0') + '.epub'));
    const fx = fake(books);
    fx.rangeRefusal = () => 'offline';
    const summary = await runExtractionQueue(fx.library, live());
    expect(summary).toEqual({ processed: 0, ready: 0, unsupported: 0, failed: 0, skipped: 0, rejectedByNative: 0, deferred: 0, stoppedBy: 'unavailable' });
    expect(fx.recorded.size).toBe(0);
    expect(fx.log.filter((l) => l.startsWith('record'))).toEqual([]);
    expect(fx.log.filter((l) => l.startsWith('range'))).toHaveLength(1);
  });

  it.each([
    ['timed-out', 'unavailable'], ['storage-error', 'unavailable'], ['secure-storage-denied', 'unavailable'],
    ['unapproved', 'session-ended'], ['inactive', 'session-ended'], ['credential-absent', 'session-ended'],
  ] as const)('stops the run on %s as %s', async (code, stoppedBy) => {
    const fx = fake([book('a.epub'), book('b.epub')]);
    fx.rangeRefusal = () => code;
    expect((await runExtractionQueue(fx.library, live())).stoppedBy).toBe(stoppedBy);
    expect(fx.recorded.size).toBe(0);
  });

  it('records a per-file provider failure as failed and carries on', async () => {
    const fx = fake([book('a.epub'), book('b.epub')]);
    fx.rangeRefusal = (path) => (path === 'a.epub' ? 'provider-request-failed' : undefined);
    expect(await runExtractionQueue(fx.library, live())).toMatchObject({ processed: 2, failed: 1, ready: 1 });
  });
});

describe('listing', () => {
  it('abandons a listing whose cursor does not advance instead of paging over it forever', async () => {
    const fx = fake([]);
    let pages = 0;
    const page = Array.from({ length: 200 }, (_, i) => row('p' + String(i).padStart(3, '0') + '.epub', 'pending', 0, ''));
    fx.library.list = async () => {
      pages += 1;
      return { ok: true, value: page };
    };
    const summary = await runExtractionQueue(fx.library, live());
    expect(summary.stoppedBy).toBe('listing-inconsistent');
    expect(pages).toBe(2);
    expect(summary.processed).toBe(0);
  });

  it('compares paths by code point like the native listing, so astral characters do not look backwards', async () => {
    const fx = fake([]);
    const named = (prefix: string, last: string) =>
      Array.from({ length: 200 }, (_, i) => row(i === 199 ? last : prefix + String(i).padStart(3, '0') + '.epub', 'pending', 0, ''));
    // U+FFFF sorts before U+10000 by code point (UTF-8 bytes) but after it by UTF-16 code unit.
    const pages = [
      named('a', String.fromCodePoint(0xffff) + '.epub'),
      named('b', String.fromCodePoint(0x10000) + '.epub'),
      named('c', String.fromCodePoint(0x10001) + '.epub'),
    ];
    let n = 0;
    fx.library.list = async (query) => ({ ok: true, value: query.status === 'pending' && n < pages.length ? pages[n++] : [] });
    const summary = await runExtractionQueue(fx.library, live());
    expect(summary.stoppedBy).toBeUndefined();
    expect(n).toBe(3);
  });
});

describe('thumbnail port', () => {
  it('is handed to extraction when given', async () => {
    const fx = fake([book('a.epub', 'pending', { cover: png(10) })]);
    const encoded = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 1));
    await runExtractionQueue(fx.library, { ...live(), makeThumbnail: async () => ({ mime: 'image/jpeg', encoded }) });
    expect(fx.recorded.get('a.epub')).toMatchObject({ thumbnail: { mime: 'image/jpeg' } });
  });
});

describe('abort', () => {
  it('does nothing when already aborted', async () => {
    const fx = fake([book('a.epub')]);
    const controller = new AbortController();
    controller.abort();
    const summary = await runExtractionQueue(fx.library, { rangeReads: undefined, signal: controller.signal });
    expect(summary).toEqual({ processed: 0, ready: 0, unsupported: 0, failed: 0, skipped: 0, rejectedByNative: 0, deferred: 0, stoppedBy: 'aborted' });
    expect(fx.log).toEqual([]);
  });

  it('stops between files after the one in progress is persisted', async () => {
    const fx = fake([book('a.epub'), book('b.epub'), book('c.epub')]);
    const controller = new AbortController();
    fx.afterRecord = (count) => { if (count === 2) controller.abort(); };
    const summary = await runExtractionQueue(fx.library, { rangeReads: undefined, signal: controller.signal });
    expect(summary).toMatchObject({ processed: 2, ready: 2, stoppedBy: 'aborted' });
    expect(fx.log.some((l) => l.endsWith('c.epub'))).toBe(false);
  });

  it('stops between the steps of one file and persists nothing for it', async () => {
    const fx = fake([book('a.epub'), book('b.epub')]);
    const controller = new AbortController();
    let reads = 0;
    const range = fx.library.readRange;
    fx.library.readRange = (file, offset, length) => {
      reads += 1;
      if (reads === 2) controller.abort();
      return range(file, offset, length);
    };
    const summary = await runExtractionQueue(fx.library, { rangeReads: undefined, signal: controller.signal });
    expect(summary).toMatchObject({ processed: 0, stoppedBy: 'aborted' });
    expect(fx.recorded.size).toBe(0);
    expect(reads).toBe(2);
  });
});
