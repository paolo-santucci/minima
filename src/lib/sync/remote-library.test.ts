// SPDX-License-Identifier: MPL-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  tauri: true,
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke, isTauri: () => host.tauri }));

import { nativeRemoteLibrary, type RemoteLibraryPort } from './remote-library';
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
      args: { kind: 'webdav', session: 7, destination: session.destination, path: file.path, revision: file.revision, maxBytes: 50 * 1024 * 1024 },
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
