/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import type { ShelfEntry } from '../shelf';
import { CloudDownloads, type CloudDownloadPorts, type CloudNotice } from './cloud-download';
import type { DownloadedFile, ObjectDownload, RemoteReply, TransferProgress } from './remote-library';
import type { SelectedTransferResult } from './selected-book';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const session = { kind: 'webdav' as const, session: 1, destination: 'https://example.test/' };
type Cloud = Extract<ShelfEntry, { origin: 'journal' }>;

const journal = (bookId: string) => ({ origin: 'journal', key: bookId, bookId, book: {} }) as unknown as Cloud;

const ok = <T,>(value: T): RemoteReply<T> => ({ ok: true, value });
const applied: SelectedTransferResult = { status: 'outcome', outcome: { kind: 'applied', revision: 2 } };
const objectFile = (sha256 = A): RemoteReply<ObjectDownload> =>
  ok({ status: 'downloaded', file: { size: 3, sha256, bytes: new Uint8Array([1, 2, 3]) } satisfies DownloadedFile });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

/** One call of the object download, answered by the test when it chooses. */
interface Reading {
  transfer: string;
  onProgress: ((progress: TransferProgress) => void) | undefined;
  reply: ReturnType<typeof deferred<RemoteReply<ObjectDownload>>>;
}

function fixture() {
  const notices: CloudNotice[] = [];
  const readings: Reading[] = [];
  const release = vi.fn(async () => {});
  const remote = {
    downloadObject: vi.fn(async (_bookId: string, transfer: string, onProgress?: (progress: TransferProgress) => void) => {
      const reply = deferred<RemoteReply<ObjectDownload>>();
      readings.push({ transfer, onProgress, reply });
      return reply.promise;
    }),
    cancelDownload: vi.fn(async () => ok('cancelling' as const)),
  };
  const ports = {
    admit: vi.fn<CloudDownloadPorts['admit']>(async () => ({ session, release })),
    remote: () => remote,
    installObject: vi.fn<CloudDownloadPorts['installObject']>(async () => applied),
    canOpen: vi.fn(() => true),
    openBook: vi.fn(),
    reloadShelf: vi.fn(async () => {}),
    notify: vi.fn((notice: CloudNotice) => { notices.push(notice); }),
  } satisfies CloudDownloadPorts;
  const downloads = new CloudDownloads(ports);
  const reading = async (index = 0) => {
    await vi.waitFor(() => expect(readings.length).toBeGreaterThan(index));
    return readings[index];
  };
  const settled = (key = A) => vi.waitFor(() => expect(downloads.state(key).kind).not.toBe('downloading'));
  return { downloads, ports, remote, notices, readings, release, reading, settled };
}

describe('CloudDownloads cancel and single download', () => {
  it('cancels on a second tap, discards late bytes and releases the ticket', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    const first = await f.reading();
    f.downloads.tap(journal(A));
    expect(f.downloads.state(A)).toEqual({ kind: 'not-on-device' });
    expect(f.notices).toEqual(['download-cancelled']);
    expect(f.remote.cancelDownload).toHaveBeenCalledWith(first.transfer);
    first.reply.resolve(objectFile());
    await f.downloads.dispose();
    expect(f.release).toHaveBeenCalledOnce();
    expect(f.ports.openBook).not.toHaveBeenCalled();
    expect(f.ports.installObject).not.toHaveBeenCalled();
  });

  it('starts the next download as soon as the cancelled one has settled', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    const first = await f.reading();
    f.downloads.tap(journal(A));
    f.downloads.tap(journal(B));
    expect(f.downloads.state(B).kind).toBe('downloading');
    expect(f.ports.admit).toHaveBeenCalledOnce();
    first.reply.reject(new Error('cancelled'));
    await f.reading(1);
    expect(f.release).toHaveBeenCalledOnce();
    expect(f.downloads.state(A)).toEqual({ kind: 'not-on-device' });
  });

  it('releases a ticket admitted after the cancel without any request', async () => {
    const f = fixture();
    const admission = deferred<{ session: typeof session; release(): Promise<void> }>();
    f.ports.admit.mockReturnValueOnce(admission.promise);
    f.downloads.tap(journal(A));
    await vi.waitFor(() => expect(f.ports.admit).toHaveBeenCalled());
    f.downloads.tap(journal(A));
    expect(f.ports.admit.mock.calls[0][0].aborted).toBe(true);
    admission.resolve({ session, release: f.release });
    await f.downloads.dispose();
    expect(f.release).toHaveBeenCalledOnce();
    expect(f.readings).toHaveLength(0);
  });

  it('refuses a second card with no request for it', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    await f.reading();
    f.downloads.tap(journal(B));
    expect(f.notices).toEqual(['another-downloading']);
    expect(f.ports.admit).toHaveBeenCalledOnce();
    expect(f.remote.downloadObject).toHaveBeenCalledOnce();
    expect(f.downloads.state(B)).toEqual({ kind: 'not-on-device' });
    expect(f.downloads.state(A).kind).toBe('downloading');
  });

  it('dispose cancels the active transfer, awaits settlement and ignores later taps', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    const first = await f.reading();
    let done = false;
    const disposed = f.downloads.dispose().then(() => { done = true; });
    expect(f.remote.cancelDownload).toHaveBeenCalledWith(first.transfer);
    await Promise.resolve();
    expect(done).toBe(false);
    first.reply.reject(new Error('cancelled'));
    await disposed;
    expect(f.release).toHaveBeenCalledOnce();
    expect(f.notices).toEqual([]);
    f.downloads.tap(journal(B));
    expect(f.ports.admit).toHaveBeenCalledOnce();
  });
});

describe('CloudDownloads progress', () => {
  it('keeps the maximum fraction and is null without a total', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    const first = await f.reading();
    expect(first.transfer).toMatch(/^[A-Za-z0-9-]{8,64}$/);
    first.onProgress?.({ received: 10, total: null });
    expect(f.downloads.state(A)).toEqual({ kind: 'downloading', fraction: null });
    first.onProgress?.({ received: 40, total: 100 });
    first.onProgress?.({ received: 30, total: 100 });
    expect(f.downloads.state(A)).toEqual({ kind: 'downloading', fraction: 0.4 });
  });

  it('ignores the progress of a transfer that is no longer the active one', async () => {
    const f = fixture();
    const listener = vi.fn();
    f.downloads.subscribe(listener);
    f.downloads.tap(journal(A));
    const first = await f.reading();
    first.reply.resolve({ ok: false, code: 'provider-request-failed' });
    await f.settled();
    f.downloads.tap(journal(A));
    const second = await f.reading(1);
    expect(second.transfer).not.toBe(first.transfer);
    const calls = listener.mock.calls.length;
    first.onProgress?.({ received: 90, total: 100 });
    expect(f.downloads.state(A)).toEqual({ kind: 'downloading', fraction: null });
    expect(listener).toHaveBeenCalledTimes(calls);
  });

  it('stops notifying after unsubscribe', () => {
    const f = fixture();
    const listener = vi.fn();
    f.downloads.subscribe(listener)();
    f.downloads.tap(journal(A));
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('CloudDownloads object download', () => {
  it('installs a verified object and opens it', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    (await f.reading()).reply.resolve(objectFile());
    await f.settled();
    expect(f.remote.downloadObject).toHaveBeenCalledWith(A, expect.any(String), expect.any(Function));
    expect(f.ports.installObject).toHaveBeenCalledWith(A, new Uint8Array([1, 2, 3]).buffer, expect.anything());
    expect(f.ports.reloadShelf).toHaveBeenCalled();
    expect(f.ports.openBook).toHaveBeenCalledWith(A);
    expect(f.release).toHaveBeenCalledOnce();
  });

  it('reports a missing object as a download that is not possible yet, without a request to install', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    (await f.reading()).reply.resolve(ok({ status: 'missing' }));
    await f.settled();
    expect(f.notices).toEqual(['cannot-download-yet']);
    expect(f.ports.installObject).not.toHaveBeenCalled();
    expect(f.downloads.state(A)).toEqual({ kind: 'not-on-device' });
    expect(f.release).toHaveBeenCalledOnce();
  });

  it('never installs an object with another identity', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    (await f.reading()).reply.resolve(objectFile(B));
    await f.settled();
    expect(f.ports.installObject).not.toHaveBeenCalled();
    expect(f.downloads.state(A)).toEqual({ kind: 'failed' });
  });

  it('never installs object bytes that arrive after the cancel', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    const first = await f.reading();
    f.downloads.tap(journal(A));
    first.reply.resolve(objectFile());
    await f.downloads.dispose();
    expect(f.ports.installObject).not.toHaveBeenCalled();
  });

  it.each([
    [{ kind: 'deferred', reason: 'reader-busy' }, [{ deferred: 'reader-busy' }]],
    [{ kind: 'refused', reason: 'unsupported-content' }, ['unsupported']],
    [{ kind: 'refused', reason: 'removed' }, ['removed-book']],
  ] as const)('maps the install outcome %o to a notice', async (outcome, expected) => {
    const f = fixture();
    f.ports.installObject.mockResolvedValueOnce({ status: 'outcome', outcome });
    f.downloads.tap(journal(A));
    (await f.reading()).reply.resolve(objectFile());
    await f.settled();
    expect(f.notices).toEqual(expected);
    expect(f.ports.openBook).not.toHaveBeenCalled();
    expect(f.downloads.state(A)).toEqual({ kind: 'not-on-device' });
  });

  it('reloads the shelf when a book turns out to be removed', async () => {
    const f = fixture();
    f.ports.installObject.mockResolvedValueOnce({ status: 'outcome', outcome: { kind: 'refused', reason: 'removed' } });
    f.downloads.tap(journal(A));
    (await f.reading()).reply.resolve(objectFile());
    await f.settled();
    expect(f.ports.reloadShelf).toHaveBeenCalled();
  });

  it.each([
    ['offline', { ok: false, code: 'offline' }, ['offline'], 'not-on-device'],
    ['contention', { ok: false, code: 'contention' }, ['another-downloading'], 'not-on-device'],
    ['another refusal', { ok: false, code: 'provider-request-failed' }, [], 'failed'],
  ] as const)('answers a refused request (%s)', async (_name, reply, expected, state) => {
    const f = fixture();
    f.downloads.tap(journal(A));
    (await f.reading()).reply.resolve(reply);
    await f.settled();
    expect(f.notices).toEqual(expected);
    expect(f.downloads.state(A)).toEqual({ kind: state });
    expect(f.ports.installObject).not.toHaveBeenCalled();
  });

  it('marks a network drop failed, and the next tap succeeds', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    const first = await f.reading();
    first.onProgress?.({ received: 1, total: 9 });
    first.reply.resolve({ ok: false, code: 'offline' });
    await f.settled();
    expect(f.downloads.state(A)).toEqual({ kind: 'failed' });
    expect(f.notices).toEqual([]);
    f.downloads.tap(journal(A));
    (await f.reading(1)).reply.resolve(objectFile());
    await f.settled();
    expect(f.downloads.state(A)).toEqual({ kind: 'not-on-device' });
    expect(f.ports.openBook).toHaveBeenCalledWith(A);
  });

  it('explains an offline tap that received nothing', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    (await f.reading()).reply.resolve({ ok: false, code: 'offline' });
    await f.settled();
    expect(f.notices).toEqual(['offline']);
    expect(f.downloads.state(A)).toEqual({ kind: 'not-on-device' });
  });

  it('marks a rejection failed and releases the ticket', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    (await f.reading()).reply.reject(new Error('boom'));
    await f.settled();
    expect(f.downloads.state(A)).toEqual({ kind: 'failed' });
    expect(f.release).toHaveBeenCalledOnce();
  });
});

describe('CloudDownloads admission and open', () => {
  it.each([['sync-off', 'offline'], ['admission-busy', 'admission-busy']] as const)(
    'admission %s notifies %s with no request', async (admission, notice) => {
      const f = fixture();
      f.ports.admit.mockResolvedValueOnce(admission);
      f.downloads.tap(journal(A));
      await f.settled();
      expect(f.notices).toEqual([notice]);
      expect(f.readings).toHaveLength(0);
      expect(f.downloads.state(A)).toEqual({ kind: 'not-on-device' });
    });

  it('installs without opening when the library cannot open', async () => {
    const f = fixture();
    f.ports.canOpen.mockReturnValue(false);
    f.downloads.tap(journal(A));
    (await f.reading()).reply.resolve(objectFile());
    await f.settled();
    expect(f.ports.reloadShelf).toHaveBeenCalled();
    expect(f.ports.openBook).not.toHaveBeenCalled();
  });

  it('opens a book that is already on the device', async () => {
    const f = fixture();
    f.ports.installObject.mockResolvedValueOnce({ status: 'already-local', book: { id: A, title: 'T', author: '', filename: 'one.epub' } });
    f.downloads.tap(journal(A));
    (await f.reading()).reply.resolve(objectFile());
    await f.settled();
    expect(f.ports.openBook).toHaveBeenCalledWith(A);
  });

  it('shows a book installed despite a late cancel, without opening it', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    const first = await f.reading();
    f.downloads.tap(journal(A));
    first.reply.resolve(objectFile());
    await f.downloads.dispose();
    expect(f.ports.openBook).not.toHaveBeenCalled();
  });

  it('does not open while the lease release failed', async () => {
    const f = fixture();
    f.ports.installObject.mockResolvedValueOnce({ ...applied, leaseReleaseFailed: true });
    f.downloads.tap(journal(A));
    (await f.reading()).reply.resolve(objectFile());
    await f.settled();
    expect(f.notices).toEqual([{ deferred: 'contention' }]);
    expect(f.ports.openBook).not.toHaveBeenCalled();
  });
});
