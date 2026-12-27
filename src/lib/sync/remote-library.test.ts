// SPDX-License-Identifier: MPL-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  tauri: true,
  Channel: class {
    constructor(readonly onmessage: (message: unknown) => void) {}
  },
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke, isTauri: () => host.tauri, Channel: host.Channel }));

import { nativeCloudDeletion, nativeCoverObjects, nativeRemoteLibrary, type RemoteLibraryPort, type TransferProgress } from './remote-library';
import type { ProviderSession } from './provider-session';
import { encodeBinary } from './native-http';

const session: ProviderSession = { kind: 'webdav', session: 7, destination: 'https://dav.example.test/books' };
const SHA = 'a'.repeat(64);
const TRANSFER = 'transfer-0001';
const triple = { kind: 'webdav', session: 7, destination: session.destination };

const b64 = (bytes: number[]) => encodeBinary(new Uint8Array(bytes).buffer);

function library(): RemoteLibraryPort {
  const port = nativeRemoteLibrary(session);
  if (port === undefined) throw new Error('expected a native adapter');
  return port;
}

function lastCall(): { command: string; args: Record<string, unknown> } {
  const call = host.invoke.mock.calls.at(-1);
  if (!call || !call[1]) throw new Error('no invocation recorded');
  return { command: call[0], args: call[1] };
}

/** The handler of the channel passed with the last call, as the native side would reach it. */
function channelOfLastCall(): (message: unknown) => void {
  const channel = lastCall().args.progress;
  if (!(channel instanceof host.Channel)) throw new Error('no channel passed');
  return channel.onmessage;
}

const native = (code: string) => ({ code, message: 'native text that must not surface' });
const downloaded = { size: 3, sha256: SHA, bytes: b64([1, 2, 3]) };

beforeEach(() => {
  host.invoke.mockReset();
  host.tauri = true;
});

describe('remote library adapter: availability', () => {
  it('is absent in the browser preview, which has no native host', () => {
    host.tauri = false;
    expect(nativeRemoteLibrary(session)).toBeUndefined();
    expect(host.invoke).not.toHaveBeenCalled();
  });
});

describe('remote library adapter: transfers', () => {
  it('downloads a minima object by book id and decodes downloaded and missing', async () => {
    host.invoke.mockResolvedValue({ status: 'downloaded', ...downloaded });
    const seen: TransferProgress[] = [];
    const reply = await library().downloadObject(SHA, TRANSFER, (p) => seen.push(p));
    expect(lastCall().command).toBe('download_remote_object');
    expect(lastCall().args).toMatchObject({ ...triple, bookId: SHA, transfer: TRANSFER });
    channelOfLastCall()({ received: 1, total: 3 });
    expect(seen).toEqual([{ received: 1, total: 3 }]);
    expect(reply).toEqual({
      ok: true,
      value: { status: 'downloaded', file: { size: 3, sha256: SHA, bytes: new Uint8Array([1, 2, 3]) } },
    });

    host.invoke.mockResolvedValue({ status: 'missing' });
    expect(await library().downloadObject(SHA, TRANSFER)).toEqual({ ok: true, value: { status: 'missing' } });
    expect(lastCall().args).toEqual({ ...triple, bookId: SHA, transfer: TRANSFER });
  });

  it('forwards only well-formed progress', async () => {
    host.invoke.mockResolvedValue({ status: 'downloaded', ...downloaded });
    const seen: TransferProgress[] = [];
    await library().downloadObject(SHA, TRANSFER, (p) => seen.push(p));
    const send = channelOfLastCall();
    send({ received: 0, total: null });
    send({ received: -1, total: 3 });
    send({ received: 1, total: 'x' });
    send('progress');
    send({ received: 3, total: 3 });
    expect(seen).toEqual([{ received: 0, total: null }, { received: 3, total: 3 }]);
  });

  it.each(['cancelling', 'not-running'] as const)('cancels a download, answering %s', async (status) => {
    host.invoke.mockResolvedValue({ status });
    expect(await library().cancelDownload(TRANSFER)).toEqual({ ok: true, value: status });
    expect(lastCall()).toEqual({ command: 'cancel_remote_download', args: { transfer: TRANSFER } });
  });

  it('never puts a credential or an authorization header in any argument', async () => {
    host.invoke.mockResolvedValue({ status: 'missing' });
    await library().downloadObject(SHA, TRANSFER);
    host.invoke.mockResolvedValue({ status: 'not-running' });
    await library().cancelDownload(TRANSFER);
    for (const [, args] of host.invoke.mock.calls) {
      expect(Object.keys(args ?? {}).join(' ')).not.toMatch(/token|secret|password|authorization|credential/i);
    }
  });
});

describe('remote library adapter: native refusals are outcomes', () => {
  it.each([
    'reauthorization-required', 'contention', 'invalid-request', 'stale-session', 'offline', 'storage-error', 'cancelled',
  ] as const)('returns %s as a value without the native message', async (code) => {
    host.invoke.mockRejectedValue(native(code));
    const port = library();
    expect(await port.downloadObject(SHA, TRANSFER)).toEqual({ ok: false, code });
    expect(await port.cancelDownload(TRANSFER)).toEqual({ ok: false, code });
  });

  it('throws the fixed error for a rejection that is not a native error', async () => {
    for (const rejection of [new Error('secret path /home/x'), 'plain string', { code: 'not-a-known-code', message: 'x' }, null]) {
      host.invoke.mockRejectedValue(rejection);
      await expect(library().downloadObject(SHA, TRANSFER)).rejects.toMatchObject({
        code: 'provider-request-failed',
        message: expect.not.stringContaining('secret'),
      });
    }
  });
});

describe('remote library adapter: malformed replies throw', () => {
  const malformed: [string, (port: RemoteLibraryPort) => Promise<unknown>, unknown][] = [
    ['an object whose size disagrees with its bytes', (p) => p.downloadObject(SHA, TRANSFER), { status: 'downloaded', size: 4, sha256: SHA, bytes: b64([1, 2, 3]) }],
    ['an object with a malformed hash', (p) => p.downloadObject(SHA, TRANSFER), { status: 'downloaded', size: 3, sha256: 'ABC', bytes: b64([1, 2, 3]) }],
    ['an object whose bytes are not base64', (p) => p.downloadObject(SHA, TRANSFER), { status: 'downloaded', size: 3, sha256: SHA, bytes: '!!!!' }],
    ['an unknown object status', (p) => p.downloadObject(SHA, TRANSFER), { status: 'weird' }],
    ['a cancel reply with an unknown status', (p) => p.cancelDownload(TRANSFER), { status: 'maybe' }],
  ];

  it.each(malformed)('rejects %s with the fixed error', async (_name, act, reply) => {
    host.invoke.mockResolvedValue(reply);
    await expect(act(library())).rejects.toMatchObject({ code: 'provider-request-failed' });
  });
});

describe('cover object adapter', () => {
  const BOOK = 'c'.repeat(64);
  const covers = () => {
    const port = nativeCoverObjects(session);
    if (port === undefined) throw new Error('expected a native adapter');
    return port;
  };

  it('is absent in the browser preview', () => {
    host.tauri = false;
    expect(nativeCoverObjects(session)).toBeUndefined();
  });

  it('sends the session triple and the book id, and nothing else, to each command', async () => {
    host.invoke.mockResolvedValue({ status: 'uploaded' });
    expect(await covers().uploadCover(BOOK)).toEqual({ ok: true, value: 'uploaded' });
    expect(lastCall()).toEqual({ command: 'upload_cover_object', args: { ...triple, bookId: BOOK } });
    host.invoke.mockResolvedValue({ status: 'stored' });
    expect(await covers().downloadCover(BOOK)).toEqual({ ok: true, value: 'stored' });
    expect(lastCall()).toEqual({ command: 'download_cover_object', args: { ...triple, bookId: BOOK } });
  });

  it('decodes every documented status', async () => {
    for (const status of ['uploaded', 'present', 'no-thumbnail']) {
      host.invoke.mockResolvedValue({ status });
      expect(await covers().uploadCover(BOOK)).toEqual({ ok: true, value: status });
    }
    for (const status of ['stored', 'held', 'not-projected', 'not-due', 'missing', 'invalid']) {
      host.invoke.mockResolvedValue({ status });
      expect(await covers().downloadCover(BOOK)).toEqual({ ok: true, value: status });
    }
  });

  it('rejects an unknown status, a status of the other command and a non-object reply', async () => {
    for (const reply of [{ status: 'surprise' }, { status: 'stored' }, { status: 7 }, 'uploaded', null, []]) {
      host.invoke.mockResolvedValue(reply);
      await expect(covers().uploadCover(BOOK)).rejects.toMatchObject({ code: 'provider-request-failed' });
    }
    for (const reply of [{ status: 'surprise' }, { status: 'uploaded' }, {}, 'stored', null]) {
      host.invoke.mockResolvedValue(reply);
      await expect(covers().downloadCover(BOOK)).rejects.toMatchObject({ code: 'provider-request-failed' });
    }
  });

  it('turns a native refusal into a value and any other rejection into the fixed error', async () => {
    host.invoke.mockRejectedValueOnce(native('reauthorization-required'));
    expect(await covers().downloadCover(BOOK)).toEqual({ ok: false, code: 'reauthorization-required' });
    host.invoke.mockRejectedValueOnce(new Error('text'));
    await expect(covers().uploadCover(BOOK)).rejects.toMatchObject({ code: 'provider-request-failed' });
  });
});

describe('cloud deletion adapter', () => {
  it('names one book of the approved session and decodes only the documented answers', async () => {
    const remove = nativeCloudDeletion(session)!;
    host.invoke.mockResolvedValue({ status: 'deleted' });
    expect(await remove(SHA)).toEqual({ ok: true, value: 'deleted' });
    expect(lastCall()).toEqual({ command: 'delete_cloud_book', args: { ...triple, bookId: SHA } });
    host.invoke.mockResolvedValue({ status: 'missing' });
    expect(await remove(SHA)).toEqual({ ok: true, value: 'missing' });
    host.invoke.mockResolvedValue({ status: 'later' });
    await expect(remove(SHA)).rejects.toMatchObject({ code: 'provider-request-failed' });
    host.invoke.mockRejectedValueOnce({ code: 'stale-session', message: 'x' });
    expect(await remove(SHA)).toEqual({ ok: false, code: 'stale-session' });
  });
});
