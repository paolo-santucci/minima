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

import { nativeRemoteLibrary, nativeRemoteShelf, type RemoteLibraryPort, type RemoteShelfPort, type TransferProgress } from './remote-library';
import { MAX_THUMBNAIL_BYTES } from '../cover-thumbnails';
import type { ProviderSession } from './provider-session';
import { encodeBinary } from './native-http';
import type { RemoteBookMetadata } from '../remote-extraction';

const session: ProviderSession = { kind: 'webdav', session: 7, destination: 'https://dav.example.test/books' };
const file = { path: 'Sub Dir/a.epub', revision: '"e1"' };
const SHA = 'a'.repeat(64);

const b64 = (bytes: number[]) => encodeBinary(new Uint8Array(bytes).buffer);

const metadata: RemoteBookMetadata = {
  title: 'T', author: 'A', subtitle: null, titleSort: 'T', authors: [{ name: 'A', sort: 'A' }], published: null,
  series: null, seriesIndex: null, publisher: null, language: 'en', isbn10: null, isbn13: null, subjects: [], pages: null,
};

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

const native = (code: string) => ({ code, message: 'native text that must not surface' });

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

describe('remote library adapter: wire shapes', () => {
  it('discovers with exactly the approved session triple and decodes the report', async () => {
    host.invoke.mockResolvedValue({ status: 'partial', added: 2, changed: 1, removed: 0, pendingExtraction: 3, notice: 'library-too-large', rangeReads: false });
    const reply = await library().discover();
    expect(lastCall()).toEqual({ command: 'discover_remote_files', args: { kind: 'webdav', session: 7, destination: session.destination } });
    expect(reply).toEqual({ ok: true, value: { status: 'partial', added: 2, changed: 1, removed: 0, pendingExtraction: 3, notice: 'library-too-large', rangeReads: false } });
  });

  it('lists by provider with camelCase paging arguments and decodes the rows', async () => {
    host.invoke.mockResolvedValue([
      { path: 'a.epub', revision: 'r1', size: 10, status: 'pending' },
      { path: 'b.epub', revision: '', size: 0, status: 'unsupported', fingerprint: 'f' },
    ]);
    const reply = await library().list({ status: 'pending', afterPath: 'x', limit: 200 });
    expect(lastCall()).toEqual({ command: 'list_remote_files', args: { provider: 'webdav', status: 'pending', afterPath: 'x', limit: 200 } });
    expect(reply).toEqual({
      ok: true,
      value: [
        { path: 'a.epub', revision: 'r1', size: 10, status: 'pending' },
        { path: 'b.epub', revision: '', size: 0, status: 'unsupported', fingerprint: 'f' },
      ],
    });
  });

  it('sends null for the paging arguments that were not given', async () => {
    host.invoke.mockResolvedValue([]);
    await library().list({});
    expect(lastCall().args).toEqual({ provider: 'webdav', status: null, afterPath: null, limit: null });
  });

  it('reads a range by path and revision and decodes the base64 bytes', async () => {
    host.invoke.mockResolvedValue({ status: 'partial', bytes: b64([1, 2, 255]), totalSize: 100 });
    const reply = await library().readRange(file, 10, 3);
    expect(lastCall()).toEqual({
      command: 'read_remote_range',
      args: { kind: 'webdav', session: 7, destination: session.destination, path: file.path, revision: file.revision, offset: 10, length: 3 },
    });
    expect(reply).toEqual({ ok: true, value: { status: 'partial', bytes: new Uint8Array([1, 2, 255]), totalSize: 100 } });
  });

  it('reports a whole-body answer as such', async () => {
    host.invoke.mockResolvedValue({ status: 'whole-body' });
    expect(await library().readRange(file, 0, 4)).toEqual({ ok: true, value: { status: 'whole-body' } });
  });

  it('downloads with maxBytes and decodes the size, the hash and the bytes', async () => {
    host.invoke.mockResolvedValue({ size: 3, sha256: SHA, bytes: b64([9, 8, 7]) });
    const reply = await library().download(file, 50 * 1024 * 1024);
    expect(lastCall()).toEqual({
      command: 'download_remote_file',
      args: { kind: 'webdav', session: 7, destination: session.destination, path: file.path, revision: file.revision, maxBytes: 50 * 1024 * 1024, purpose: 'extraction' },
    });
    expect(reply).toEqual({ ok: true, value: { size: 3, sha256: SHA, bytes: new Uint8Array([9, 8, 7]) } });
  });

  it('links with the hash natively attested and decodes the typed status', async () => {
    host.invoke.mockResolvedValue({ status: 'already-linked' });
    const reply = await library().link(file, SHA);
    expect(lastCall()).toEqual({
      command: 'link_remote_file',
      args: { kind: 'webdav', session: 7, destination: session.destination, path: file.path, revision: file.revision, sha256: SHA },
    });
    expect(reply).toEqual({ ok: true, value: 'already-linked' });
  });

  it('records a ready result with the metadata object and the thumbnail as { mime, encoded }', async () => {
    host.invoke.mockResolvedValue(null);
    const reply = await library().record(file, { status: 'ready', metadata, thumbnail: { mime: 'image/png', bytes: new Uint8Array([0x89, 0x50]) } });
    expect(lastCall()).toEqual({
      command: 'record_remote_metadata',
      args: {
        kind: 'webdav', session: 7, destination: session.destination, path: file.path, revision: file.revision,
        status: 'ready', metadata, thumbnail: { mime: 'image/png', encoded: b64([0x89, 0x50]) },
      },
    });
    expect(reply).toEqual({ ok: true, value: null });
  });

  it.each(['unsupported', 'failed'] as const)('records %s with neither metadata nor thumbnail', async (status) => {
    host.invoke.mockResolvedValue(null);
    await library().record(file, { status });
    expect(lastCall().args).toMatchObject({ status, metadata: null, thumbnail: null });
  });

  it('records a ready result without a cover as a null thumbnail', async () => {
    host.invoke.mockResolvedValue(null);
    await library().record(file, { status: 'ready', metadata });
    expect(lastCall().args.thumbnail).toBeNull();
  });

  it('never puts a credential or an authorization header in any argument', async () => {
    host.invoke.mockResolvedValue(null);
    const port = library();
    await port.record(file, { status: 'failed' });
    host.invoke.mockResolvedValue({ status: 'whole-body' });
    await port.readRange(file, 0, 1);
    for (const [, args] of host.invoke.mock.calls) {
      expect(Object.keys(args ?? {}).join(' ')).not.toMatch(/token|secret|password|authorization|credential/i);
    }
  });
});

describe('remote library adapter: native refusals are outcomes', () => {
  it.each([
    'revision-changed', 'remote-file-gone', 'range-unsupported', 'reauthorization-required', 'contention',
    'invalid-request', 'invalid-remote-path', 'stale-session', 'offline', 'storage-error',
  ] as const)('returns %s as a value without the native message', async (code) => {
    host.invoke.mockRejectedValue(native(code));
    const port = library();
    expect(await port.readRange(file, 0, 1)).toEqual({ ok: false, code });
    expect(await port.download(file, 10)).toEqual({ ok: false, code });
    expect(await port.record(file, { status: 'failed' })).toEqual({ ok: false, code });
    expect(await port.list({})).toEqual({ ok: false, code });
    expect(await port.discover()).toEqual({ ok: false, code });
    expect(await port.link(file, SHA)).toEqual({ ok: false, code });
  });

  it('throws the fixed error for a rejection that is not a native error', async () => {
    for (const rejection of [new Error('secret path /home/x'), 'plain string', { code: 'not-a-known-code', message: 'x' }, null]) {
      host.invoke.mockRejectedValue(rejection);
      await expect(library().download(file, 10)).rejects.toMatchObject({ code: 'provider-request-failed', message: expect.not.stringContaining('secret') });
    }
  });
});

describe('remote library adapter: malformed replies throw', () => {
  const malformed: [string, (port: RemoteLibraryPort) => Promise<unknown>, unknown][] = [
    ['a range whose bytes are not base64', (p) => p.readRange(file, 0, 3), { status: 'partial', bytes: '!!!!', totalSize: 5 }],
    ['a range shorter than requested', (p) => p.readRange(file, 0, 4), { status: 'partial', bytes: b64([1, 2, 3]), totalSize: 5 }],
    ['a range with a missing total size', (p) => p.readRange(file, 0, 3), { status: 'partial', bytes: b64([1, 2, 3]) }],
    ['an unknown range status', (p) => p.readRange(file, 0, 3), { status: 'weird' }],
    ['a download whose size disagrees with its bytes', (p) => p.download(file, 10), { size: 4, sha256: SHA, bytes: b64([1, 2, 3]) }],
    ['a download with a malformed hash', (p) => p.download(file, 10), { size: 3, sha256: 'ABC', bytes: b64([1, 2, 3]) }],
    ['a listing that is not an array', (p) => p.list({}), { path: 'a' }],
    ['a listing row with an unknown status', (p) => p.list({}), [{ path: 'a', revision: 'r', size: 1, status: 'done' }]],
    ['a listing row with a negative size', (p) => p.list({}), [{ path: 'a', revision: 'r', size: -1, status: 'ready' }]],
    ['a report with an unknown status', (p) => p.discover(), { status: 'done', added: 0, changed: 0, removed: 0, pendingExtraction: 0 }],
    ['a report with an unknown notice', (p) => p.discover(), { status: 'complete', added: 0, changed: 0, removed: 0, pendingExtraction: 0, notice: 'nope' }],
    ['a link reply with an unknown status', (p) => p.link(file, SHA), { status: 'merged' }],
    ['a link reply that is a bare string', (p) => p.link(file, SHA), 'linked'],
    ['a recording reply that is not null', (p) => p.record(file, { status: 'failed' }), { stored: true }],
  ];

  it.each(malformed)('rejects %s with the fixed error', async (_name, act, reply) => {
    host.invoke.mockResolvedValue(reply);
    await expect(act(library())).rejects.toMatchObject({ code: 'provider-request-failed' });
  });
});

const TRANSFER = 'transfer-0001';
const triple = { kind: 'webdav', session: 7, destination: session.destination };

function shelfPort(): RemoteShelfPort {
  const port = nativeRemoteShelf('webdav');
  if (port === undefined) throw new Error('expected a native adapter');
  return port;
}

/** The handler of the channel passed with the last call, as the native side would reach it. */
function channelOfLastCall(): (message: unknown) => void {
  const channel = lastCall().args.progress;
  if (!(channel instanceof host.Channel)) throw new Error('no channel passed');
  return channel.onmessage;
}

const readyRow = {
  path: 'a.epub', revision: 'r1', size: 10, status: 'ready', fingerprint: SHA, metadata, thumbnail: true,
};
const page = { scope: 'current', rows: [readyRow], unread: 2, listingComplete: true, next: { path: 'a.epub', revision: 'r1' } };

describe('remote library adapter: transfers', () => {
  const downloaded = { size: 3, sha256: SHA, bytes: b64([1, 2, 3]) };

  it('sends purpose, transfer and a channel, and forwards only well-formed progress', async () => {
    host.invoke.mockResolvedValue(downloaded);
    const seen: TransferProgress[] = [];
    await library().download(file, 10, { purpose: 'open', transfer: TRANSFER, onProgress: (p) => seen.push(p) });
    expect(lastCall().args).toMatchObject({ purpose: 'open', transfer: TRANSFER });
    const send = channelOfLastCall();
    send({ received: 0, total: null });
    send({ received: -1, total: 3 });
    send({ received: 1, total: 'x' });
    send('progress');
    send({ received: 3, total: 3 });
    expect(seen).toEqual([{ received: 0, total: null }, { received: 3, total: 3 }]);
  });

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

  it.each(['cancelling', 'not-running'] as const)('cancels a download and a discovery, answering %s', async (status) => {
    host.invoke.mockResolvedValue({ status });
    expect(await library().cancelDownload(TRANSFER)).toEqual({ ok: true, value: status });
    expect(lastCall()).toEqual({ command: 'cancel_remote_download', args: { transfer: TRANSFER } });
    expect(await library().cancelDiscovery()).toEqual({ ok: true, value: status });
    expect(lastCall()).toEqual({ command: 'cancel_remote_discovery', args: {} });
  });

  it('records a confirmed object for the approved session', async () => {
    host.invoke.mockResolvedValue(null);
    expect(await library().recordObject(SHA)).toEqual({ ok: true, value: null });
    expect(lastCall()).toEqual({ command: 'record_remote_object', args: { ...triple, bookId: SHA } });
  });
});

describe('remote shelf adapter', () => {
  const books = [{ bookId: SHA, sources: [{ path: 'a.epub', revision: 'r1', size: 10 }] }];
  const match = { bookId: SHA, presence: 'listed', rows: [{ path: 'a.epub', revision: 'r1' }], objectConfirmed: false };

  it('is absent in the browser preview', () => {
    host.tauri = false;
    expect(nativeRemoteShelf('webdav')).toBeUndefined();
    expect(host.invoke).not.toHaveBeenCalled();
  });

  it('reads a page without a session and decodes rows and cursor', async () => {
    host.invoke.mockResolvedValue(page);
    expect(await shelfPort().shelf()).toEqual({ ok: true, value: page });
    expect(lastCall()).toEqual({ command: 'list_remote_shelf', args: { provider: 'webdav', after: null } });
    await shelfPort().shelf(file);
    expect(lastCall().args).toEqual({ provider: 'webdav', after: file });
  });

  it('decodes a not-current page with no cursor', async () => {
    const empty = { scope: 'not-current', rows: [], unread: 0, listingComplete: false };
    host.invoke.mockResolvedValue(empty);
    expect(await shelfPort().shelf()).toEqual({ ok: true, value: empty });
  });

  it('decodes a thumbnail to bytes and keeps null', async () => {
    host.invoke.mockResolvedValue({ mime: 'image/png', encoded: b64([1, 2]) });
    expect(await shelfPort().thumbnail(file)).toEqual({ ok: true, value: { mime: 'image/png', bytes: new Uint8Array([1, 2]) } });
    expect(lastCall()).toEqual({ command: 'read_remote_thumbnail', args: { provider: 'webdav', path: file.path, revision: file.revision } });
    host.invoke.mockResolvedValue(null);
    expect(await shelfPort().thumbnail(file)).toEqual({ ok: true, value: null });
  });

  it('matches sources sending only path and revision', async () => {
    host.invoke.mockResolvedValue([match]);
    expect(await shelfPort().matchSources(books)).toEqual({ ok: true, value: [match] });
    expect(lastCall()).toEqual({
      command: 'match_listed_sources',
      args: { provider: 'webdav', books: [{ bookId: SHA, sources: [{ path: 'a.epub', revision: 'r1' }] }] },
    });
  });

  it('returns a native refusal as a value', async () => {
    host.invoke.mockRejectedValue(native('storage-error'));
    expect(await shelfPort().shelf()).toEqual({ ok: false, code: 'storage-error' });
    expect(await shelfPort().matchSources(books)).toEqual({ ok: false, code: 'storage-error' });
  });

  const shelf = (p: RemoteShelfPort) => p.shelf();
  const thumbnail = (p: RemoteShelfPort) => p.thumbnail(file);
  const matching = (p: RemoteShelfPort) => p.matchSources(books);
  const row = (change: Record<string, unknown>) => ({ ...page, rows: [{ ...readyRow, ...change }] });

  const malformed: [string, (port: RemoteShelfPort) => Promise<unknown>, unknown][] = [
    ['an unknown scope', shelf, { ...page, scope: 'stale' }],
    ['more than 500 rows', shelf, { ...page, rows: Array.from({ length: 501 }, () => readyRow) }],
    ['a negative unread count', shelf, { ...page, unread: -1 }],
    ['a non-boolean completeness', shelf, { ...page, listingComplete: 1 }],
    ['a malformed cursor', shelf, { ...page, next: { path: 'a' } }],
    ['a removed row', shelf, row({ status: 'no-remote-copy' })],
    ['a malformed fingerprint', shelf, row({ fingerprint: 'f' })],
    ['a non-boolean thumbnail flag', shelf, row({ thumbnail: 'yes' })],
    ['metadata that is not an object', shelf, row({ metadata: 'x' })],
    ['metadata with a wrong field type', shelf, row({ metadata: { ...metadata, pages: '3' } })],
    ['metadata with a malformed author', shelf, row({ metadata: { ...metadata, authors: [{ name: 'A' }] } })],
    ['metadata with a non-string subject', shelf, row({ metadata: { ...metadata, subjects: [1] } })],
    ['an unknown thumbnail type', thumbnail, { mime: 'image/gif', encoded: b64([1]) }],
    ['an empty thumbnail', thumbnail, { mime: 'image/png', encoded: '' }],
    ['an oversize thumbnail', thumbnail, { mime: 'image/png', encoded: b64(new Array(MAX_THUMBNAIL_BYTES + 1).fill(0)) }],
    ['fewer matches than asked', matching, []],
    ['more matches than asked', matching, [match, match]],
    ['a match for another book', matching, [{ ...match, bookId: 'b'.repeat(64) }]],
    ['an unknown presence', matching, [{ ...match, presence: 'maybe' }]],
    ['a match row without a revision', matching, [{ ...match, rows: [{ path: 'a' }] }]],
    ['a non-boolean confirmation', matching, [{ ...match, objectConfirmed: null }]],
  ];

  it.each(malformed)('rejects %s as a broken boundary', async (_name, act, reply) => {
    host.invoke.mockResolvedValue(reply);
    await expect(act(shelfPort())).rejects.toMatchObject({ code: 'provider-request-failed' });
  });

  const malformedCommands: [string, (port: RemoteLibraryPort) => Promise<unknown>, unknown][] = [
    ['an unknown object status', (p) => p.downloadObject(SHA, TRANSFER), { status: 'gone' }],
    ['an object with a wrong size', (p) => p.downloadObject(SHA, TRANSFER), { status: 'downloaded', size: 2, sha256: SHA, bytes: b64([1]) }],
    ['an unknown download cancel status', (p) => p.cancelDownload(TRANSFER), { status: 'done' }],
    ['an unknown discovery cancel status', (p) => p.cancelDiscovery(), 'cancelling'],
    ['an object recording that is not null', (p) => p.recordObject(SHA), {}],
  ];

  it.each(malformedCommands)('rejects %s as a broken boundary', async (_name, act, reply) => {
    host.invoke.mockResolvedValue(reply);
    await expect(act(library())).rejects.toMatchObject({ code: 'provider-request-failed' });
  });
});
