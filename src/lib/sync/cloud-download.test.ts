/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import type { ShelfEntry } from '../shelf';
import { CloudDownloads, type CloudDownloadPorts, type CloudNotice } from './cloud-download';
import type { DiscoveredDownloadResult } from './discovered-download';
import type { Change } from './journal';
import type { DownloadedFile, DownloadOptions, ObjectDownload, RemoteReply, TransferProgress } from './remote-library';
import type { SelectedTransferResult, TransferFlowControl } from './selected-book';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const r1 = { path: 'one.epub', revision: '1' };
const r2 = { path: 'two.epub', revision: '2' };
const session = { kind: 'webdav' as const, session: 1, destination: 'https://example.test/' };
type Cloud = Extract<ShelfEntry, { origin: 'journal' | 'found' }>;

const journal = (bookId: string, rows = [r1]) => ({ origin: 'journal', key: bookId, bookId, book: {}, rows }) as unknown as Cloud;
const found = (unsupported = false) =>
  ({ origin: 'found', key: 'file:1:one.epub', file: { ...r1, size: 3 }, book: {}, fileName: 'one.epub', unsupported }) as unknown as Cloud;

const change: Change = { kind: 'book', bookId: A, value: { title: 'T', author: '', filename: 'one.epub' } };
const opened = (value: Change | null = null): DiscoveredDownloadResult =>
  ({ kind: 'opened', bookId: A, change: value, parents: ['p'] });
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

interface Opening {
  flow: TransferFlowControl;
  options: DownloadOptions;
  generation: number;
  reply: ReturnType<typeof deferred<DiscoveredDownloadResult>>;
}

function fixture() {
  const notices: CloudNotice[] = [];
  const openings: Opening[] = [];
  const release = vi.fn(async () => {});
  const remote = {
    download: vi.fn(),
    downloadObject: vi.fn(async (): Promise<RemoteReply<ObjectDownload>> => ok({ status: 'missing' })),
    cancelDownload: vi.fn(async () => ok('cancelling' as const)),
    recordObject: vi.fn(async (): Promise<RemoteReply<null>> => ok(null)),
  };
  const ports = {
    admit: vi.fn<CloudDownloadPorts['admit']>(async () => ({ session, release })),
    remote: () => remote,
    openDiscovered: vi.fn<CloudDownloadPorts['openDiscovered']>((_session, _file, flow, _expected, options) => {
      const reply = deferred<DiscoveredDownloadResult>();
      openings.push({ flow, options, generation: flow.generation(), reply });
      return reply.promise;
    }),
    installObject: vi.fn<CloudDownloadPorts['installObject']>(async () => applied),
    appendSource: vi.fn<CloudDownloadPorts['appendSource']>(async () => 'appended'),
    canOpen: vi.fn(() => true),
    openBook: vi.fn(),
    reloadShelf: vi.fn(async () => {}),
    notify: vi.fn((notice: CloudNotice) => { notices.push(notice); }),
  } satisfies CloudDownloadPorts;
  const downloads = new CloudDownloads(ports);
  const opening = async (index = 0) => {
    await vi.waitFor(() => expect(openings.length).toBeGreaterThan(index));
    return openings[index];
  };
  const settled = (key = A) => vi.waitFor(() => expect(downloads.state(key).kind).not.toBe('downloading'));
  return { downloads, ports, remote, notices, openings, release, opening, settled };
}

describe('CloudDownloads cancel and single download', () => {
  it('cancels on a second tap, discards late bytes and releases the ticket', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    const first = await f.opening();
    f.downloads.tap(journal(A));
    expect(f.downloads.state(A)).toEqual({ kind: 'not-on-device' });
    expect(f.notices).toEqual(['download-cancelled']);
    expect(f.remote.cancelDownload).toHaveBeenCalledWith(first.options.transfer);
    expect(first.flow.isCurrent(first.generation)).toBe(false);
    first.reply.resolve({ kind: 'refused', reason: 'cancelled' });
    await f.downloads.dispose();
    expect(f.release).toHaveBeenCalledOnce();
    expect(f.ports.openBook).not.toHaveBeenCalled();
    expect(f.ports.installObject).not.toHaveBeenCalled();
    expect(f.remote.downloadObject).not.toHaveBeenCalled();
  });

  it('never installs object bytes that arrive after the cancel', async () => {
    const f = fixture();
    const reply = deferred<RemoteReply<ObjectDownload>>();
    f.remote.downloadObject.mockReturnValueOnce(reply.promise);
    f.downloads.tap(journal(A, []));
    await vi.waitFor(() => expect(f.remote.downloadObject).toHaveBeenCalled());
    f.downloads.tap(journal(A, []));
    reply.resolve(objectFile());
    await f.downloads.dispose();
    expect(f.ports.installObject).not.toHaveBeenCalled();
  });

  it('starts the next download as soon as the cancelled one has settled', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    const first = await f.opening();
    f.downloads.tap(journal(A));
    f.downloads.tap(journal(B));
    expect(f.downloads.state(B).kind).toBe('downloading');
    expect(f.ports.admit).toHaveBeenCalledOnce();
    first.reply.reject(new Error('cancelled'));
    await f.opening(1);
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
    expect(f.openings).toHaveLength(0);
  });

  it('refuses a second card with no request for it', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    await f.opening();
    f.downloads.tap(journal(B));
    expect(f.notices).toEqual(['another-downloading']);
    expect(f.ports.admit).toHaveBeenCalledOnce();
    expect(f.ports.openDiscovered).toHaveBeenCalledOnce();
    expect(f.downloads.state(B)).toEqual({ kind: 'not-on-device' });
    expect(f.downloads.state(A).kind).toBe('downloading');
  });

  it('dispose cancels the active transfer, awaits settlement and ignores later taps', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    const first = await f.opening();
    let done = false;
    const disposed = f.downloads.dispose().then(() => { done = true; });
    expect(f.remote.cancelDownload).toHaveBeenCalledWith(first.options.transfer);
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
  it('keeps the maximum fraction, ignores other transfers and is null without a total', async () => {
    const f = fixture();
    const listener = vi.fn();
    f.downloads.subscribe(listener);
    f.downloads.tap(journal(A, [r1, r2]));
    const first = await f.opening();
    const report = (o: Opening, p: TransferProgress) => o.options.onProgress?.(p);
    expect(first.options).toMatchObject({ purpose: 'open', transfer: expect.stringMatching(/^[A-Za-z0-9-]{8,64}$/) });
    report(first, { received: 10, total: null });
    expect(f.downloads.state(A)).toEqual({ kind: 'downloading', fraction: null });
    report(first, { received: 40, total: 100 });
    report(first, { received: 30, total: 100 });
    expect(f.downloads.state(A)).toEqual({ kind: 'downloading', fraction: 0.4 });
    first.reply.resolve({ kind: 'remote-file-gone' });
    const second = await f.opening(1);
    expect(second.options.transfer).not.toBe(first.options.transfer);
    const calls = listener.mock.calls.length;
    report(first, { received: 90, total: 100 });
    expect(f.downloads.state(A)).toEqual({ kind: 'downloading', fraction: 0.4 });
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

describe('CloudDownloads resolver', () => {
  it('moves to the next listed row and opens it', async () => {
    const f = fixture();
    f.downloads.tap(journal(A, [r1, r2]));
    (await f.opening()).reply.resolve({ kind: 'remote-file-gone' });
    (await f.opening(1)).reply.resolve(opened());
    await f.settled();
    expect(f.ports.openDiscovered.mock.calls.map(c => [c[1], c[3]])).toEqual([[r1, A], [r2, A]]);
    expect(f.remote.downloadObject).not.toHaveBeenCalled();
    expect(f.ports.reloadShelf).toHaveBeenCalled();
    expect(f.ports.openBook).toHaveBeenCalledWith(A);
    expect(f.release).toHaveBeenCalledOnce();
  });

  it('falls back to the object when every row fails, and reports a missing copy', async () => {
    const f = fixture();
    f.downloads.tap(journal(A, [r1, r2]));
    (await f.opening()).reply.resolve({ kind: 'verification-failed' });
    (await f.opening(1)).reply.resolve({ kind: 'revision-changed' });
    await f.settled();
    expect(f.remote.downloadObject).toHaveBeenCalledWith(A, expect.any(String), expect.any(Function));
    expect(f.notices).toEqual(['cannot-download-yet']);
    expect(f.downloads.state(A)).toEqual({ kind: 'not-on-device' });
    expect(f.release).toHaveBeenCalledOnce();
  });

  it('installs a verified object and opens it without appending a source', async () => {
    const f = fixture();
    f.remote.downloadObject.mockResolvedValueOnce(objectFile());
    f.downloads.tap(journal(A, []));
    await f.settled();
    expect(f.ports.installObject).toHaveBeenCalledWith(A, new Uint8Array([1, 2, 3]).buffer, expect.anything());
    expect(f.ports.appendSource).not.toHaveBeenCalled();
    expect(f.ports.openBook).toHaveBeenCalledWith(A);
  });

  it.each([
    ['installed', applied],
    ['already on the device', { status: 'already-local', book: { id: A, title: 'T', author: '', filename: 'one.epub' } }],
  ] as const)('records the object as confirmed once it is verified and %s', async (_name, result) => {
    const f = fixture();
    const remoteFor = vi.fn(() => f.remote);
    f.ports.remote = remoteFor;
    f.remote.downloadObject.mockResolvedValueOnce(objectFile());
    f.ports.installObject.mockResolvedValueOnce(result);
    f.downloads.tap(journal(A, []));
    await f.settled();
    expect(remoteFor).toHaveBeenCalledWith(session);
    expect(f.remote.recordObject).toHaveBeenCalledExactlyOnceWith(A);
    expect(f.remote.recordObject.mock.invocationCallOrder[0])
      .toBeGreaterThan(f.ports.installObject.mock.invocationCallOrder[0]);
    expect(f.remote.recordObject.mock.invocationCallOrder[0]).toBeLessThan(f.release.mock.invocationCallOrder[0]);
  });

  it.each([
    ['another identity', objectFile(B), applied],
    ['a deferred install', objectFile(), { status: 'outcome', outcome: { kind: 'deferred', reason: 'reader-busy' } }],
    ['a refused install', objectFile(), { status: 'outcome', outcome: { kind: 'refused', reason: 'unsupported-content' } }],
  ] as const)('records nothing for %s', async (_name, reply, result) => {
    const f = fixture();
    f.remote.downloadObject.mockResolvedValueOnce(reply);
    f.ports.installObject.mockResolvedValueOnce(result);
    f.downloads.tap(journal(A, []));
    await f.settled();
    expect(f.remote.recordObject).not.toHaveBeenCalled();
  });

  it.each(['refused', 'rejected'] as const)('keeps the download when the confirmation is %s', async failure => {
    const f = fixture();
    f.remote.downloadObject.mockResolvedValueOnce(objectFile());
    if (failure === 'refused') f.remote.recordObject.mockResolvedValueOnce({ ok: false, code: 'stale-session' });
    else f.remote.recordObject.mockRejectedValueOnce(new Error('storage'));
    f.downloads.tap(journal(A, []));
    await f.settled();
    expect(f.ports.openBook).toHaveBeenCalledWith(A);
    expect(f.notices).toEqual([]);
    expect(f.downloads.state(A)).toEqual({ kind: 'not-on-device' });
  });

  it('never installs an object with another identity', async () => {
    const f = fixture();
    f.remote.downloadObject.mockResolvedValueOnce(objectFile(B));
    f.downloads.tap(journal(A, []));
    await f.settled();
    expect(f.ports.installObject).not.toHaveBeenCalled();
    expect(f.downloads.state(A)).toEqual({ kind: 'failed' });
  });

  it.each([
    [{ kind: 'deferred', reason: 'reader-busy' }, [{ deferred: 'reader-busy' }]],
    [{ kind: 'refused', reason: 'unsupported-content' }, ['unsupported']],
  ] as const)('maps the object install outcome %o to a notice', async (outcome, expected) => {
    const f = fixture();
    f.remote.downloadObject.mockResolvedValueOnce(objectFile());
    f.ports.installObject.mockResolvedValueOnce({ status: 'outcome', outcome });
    f.downloads.tap(journal(A, []));
    await f.settled();
    expect(f.notices).toEqual(expected);
    expect(f.ports.openBook).not.toHaveBeenCalled();
    expect(f.downloads.state(A)).toEqual({ kind: 'not-on-device' });
  });

  it('marks a network drop failed without fallback, and the next tap succeeds', async () => {
    const f = fixture();
    f.downloads.tap(journal(A, [r1, r2]));
    const first = await f.opening();
    first.options.onProgress?.({ received: 1, total: 9 });
    first.reply.resolve({ kind: 'offline', message: "This book isn't on this device yet. Connect to download it." });
    await f.settled();
    expect(f.downloads.state(A)).toEqual({ kind: 'failed' });
    expect(f.openings).toHaveLength(1);
    expect(f.remote.downloadObject).not.toHaveBeenCalled();
    f.downloads.tap(journal(A, [r1, r2]));
    (await f.opening(1)).reply.resolve(opened());
    await f.settled();
    expect(f.downloads.state(A)).toEqual({ kind: 'not-on-device' });
    expect(f.ports.openBook).toHaveBeenCalledWith(A);
  });

  it('explains an offline tap that received nothing', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    (await f.opening()).reply.resolve({ kind: 'offline', message: "This book isn't on this device yet. Connect to download it." });
    await f.settled();
    expect(f.notices).toEqual(['offline']);
    expect(f.downloads.state(A)).toEqual({ kind: 'not-on-device' });
  });

  it('marks a rejection failed and releases the ticket', async () => {
    const f = fixture();
    f.downloads.tap(journal(A, [r1, r2]));
    (await f.opening()).reply.reject(new Error('boom'));
    await f.settled();
    expect(f.downloads.state(A)).toEqual({ kind: 'failed' });
    expect(f.openings).toHaveLength(1);
    expect(f.release).toHaveBeenCalledOnce();
  });

  it('tries the next copy when reading one listed file fails', async () => {
    const f = fixture();
    f.downloads.tap(journal(A, [r1, r2]));
    (await f.opening()).reply.reject({ code: 'provider-request-failed' });
    (await f.opening(1)).reply.resolve(opened());
    await f.settled();
    expect(f.ports.openBook).toHaveBeenCalledWith(A);
  });

  it('marks the card failed, not unavailable, when a listed copy failed and there is no object', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    (await f.opening()).reply.reject({ code: 'timed-out' });
    await f.settled();
    expect(f.remote.downloadObject).toHaveBeenCalled();
    expect(f.notices).toEqual([]);
    expect(f.downloads.state(A)).toEqual({ kind: 'failed' });
  });

  it('says why a removed book is not offered and reloads the shelf', async () => {
    const f = fixture();
    f.downloads.tap(found());
    (await f.opening()).reply.resolve({ kind: 'refused', reason: 'removed' });
    await f.settled('file:1:one.epub');
    expect(f.notices).toEqual(['removed-book']);
    expect(f.ports.reloadShelf).toHaveBeenCalled();
  });

  it('opens a found file with no expected identity and never asks for an object', async () => {
    const f = fixture();
    f.downloads.tap(found());
    (await f.opening()).reply.resolve({ kind: 'verification-failed' });
    await f.settled('file:1:one.epub');
    expect(f.ports.openDiscovered.mock.calls[0][1]).toEqual(r1);
    expect(f.ports.openDiscovered.mock.calls[0][3]).toBeUndefined();
    expect(f.remote.downloadObject).not.toHaveBeenCalled();
    expect(f.downloads.state('file:1:one.epub')).toEqual({ kind: 'failed' });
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
      expect(f.openings).toHaveLength(0);
      expect(f.remote.downloadObject).not.toHaveBeenCalled();
      expect(f.downloads.state(A)).toEqual({ kind: 'not-on-device' });
    });

  it('explains an unsupported file with no request', () => {
    const f = fixture();
    f.downloads.tap(found(true));
    expect(f.notices).toEqual(['unsupported']);
    expect(f.ports.admit).not.toHaveBeenCalled();
  });

  it('installs without opening when the library cannot open', async () => {
    const f = fixture();
    f.ports.canOpen.mockReturnValue(false);
    f.downloads.tap(journal(A));
    (await f.opening()).reply.resolve(opened());
    await f.settled();
    expect(f.ports.reloadShelf).toHaveBeenCalled();
    expect(f.ports.openBook).not.toHaveBeenCalled();
  });

  it('appends nothing and opens nothing on a deferral', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    (await f.opening()).reply.resolve({ kind: 'deferred', reason: 'capture-pending' });
    await f.settled();
    expect(f.notices).toEqual([{ deferred: 'pending-capture' }]);
    expect(f.ports.appendSource).not.toHaveBeenCalled();
    expect(f.ports.openBook).not.toHaveBeenCalled();
    expect(f.release).toHaveBeenCalledOnce();
  });

  it('appends the source with exactly the reviewed parents', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    (await f.opening()).reply.resolve(opened(change));
    await f.settled();
    expect(f.ports.appendSource).toHaveBeenCalledWith(change, ['p']);
    expect(f.ports.openBook).toHaveBeenCalledWith(A);
  });

  it('re-reviews a stale append at most 3 times and keeps the book local', async () => {
    const f = fixture();
    f.ports.appendSource.mockResolvedValue('stale');
    f.downloads.tap(journal(A));
    for (let i = 0; i < 4; i++) (await f.opening(i)).reply.resolve(opened(change));
    await f.settled();
    expect(f.ports.appendSource).toHaveBeenCalledTimes(4);
    expect(f.openings).toHaveLength(4);
    expect(f.ports.openBook).toHaveBeenCalledWith(A);
  });

  it('keeps the installed book when the append rejects', async () => {
    const f = fixture();
    f.ports.appendSource.mockRejectedValue(new Error('storage'));
    f.downloads.tap(journal(A));
    (await f.opening()).reply.resolve(opened(change));
    await f.settled();
    expect(f.downloads.state(A)).toEqual({ kind: 'not-on-device' });
    expect(f.ports.openBook).toHaveBeenCalledWith(A);
  });

  it('records the source of a book installed despite a late cancel, without opening it', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    const first = await f.opening();
    f.downloads.tap(journal(A));
    first.reply.resolve(opened(change));
    await f.downloads.dispose();
    expect(f.ports.appendSource).toHaveBeenCalledOnce();
    expect(f.ports.reloadShelf).toHaveBeenCalled();
    expect(f.ports.openBook).not.toHaveBeenCalled();
  });

  it('does not open while the lease release failed', async () => {
    const f = fixture();
    f.downloads.tap(journal(A));
    (await f.opening()).reply.resolve({ kind: 'opened', bookId: A, change: null, parents: [], leaseReleaseFailed: true });
    await f.settled();
    expect(f.notices).toEqual([{ deferred: 'contention' }]);
    expect(f.ports.openBook).not.toHaveBeenCalled();
  });
});
