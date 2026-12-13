/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke }));

import { decodeBinary, encodeBinary, nativeBinaryTransport, nativeHttpTransport } from './native-http';
import type { ProviderSession } from './provider-session';

/**
 * Returns the argument object of a recorded invocation, failing loudly when a
 * call is missing so a broken transport cannot silently pass.
 */
function argsOf(call: readonly [string, Record<string, unknown>?] | undefined): Record<string, unknown> {
  if (!call || call.length < 2 || !call[1]) throw new Error('missing invocation arguments');
  return call[1];
}

describe('native binary IPC codec', () => {
  it('round trips arbitrary binary data across chunk boundaries', () => {
    const bytes = Uint8Array.from({length: 50001}, (_, i) => i % 256);
    expect(new Uint8Array(decodeBinary(encodeBinary(bytes.buffer)))).toEqual(bytes);
    expect(encodeBinary(new Uint8Array([0,255,128]).buffer)).toBe('AP+A');
  });

  it('supports empty provider responses and rejects empty uploads or malformed data', () => {
    expect(decodeBinary('').byteLength).toBe(0);
    expect(() => encodeBinary(new ArrayBuffer(0))).toThrow();
    expect(() => decodeBinary('!===')).toThrow();
    expect(() => decodeBinary('A')).toThrow();
  });
});

const session: ProviderSession = { kind: 'dropbox', session: 7, destination: '/Apps/minima' };

describe('native provider transports', () => {
  beforeEach(() => host.invoke.mockReset());

  it('invokes sync_provider_request with exactly kind, session, destination and request', async () => {
    host.invoke.mockResolvedValue({ status: 200, headers: {}, body: 'ok' });
    const request = {
      method: 'POST' as const,
      url: 'https://content.dropboxapi.com/2/files/download',
      headers: { 'Dropbox-API-Arg': '{"path":"/Apps/minima/x"}' },
    };
    const response = await nativeHttpTransport(session).request(request);
    expect(response).toEqual({ status: 200, headers: {}, body: 'ok' });
    expect(host.invoke).toHaveBeenCalledTimes(1);
    const [command, args] = host.invoke.mock.calls[0];
    expect(command).toBe('sync_provider_request');
    expect(Object.keys(argsOf([command, args])).sort()).toEqual(['destination', 'kind', 'request', 'session']);
    expect(argsOf([command, args])).toEqual({
      kind: 'dropbox',
      session: 7,
      destination: '/Apps/minima',
      request,
    });
  });

  it('invokes sync_provider_binary with the encoded body and decodes the reply', async () => {
    host.invoke.mockResolvedValue({ status: 200, encoded: 'AP+A' });
    const body = new Uint8Array([0, 255, 128]).buffer;
    const result = await nativeBinaryTransport(session).request({
      method: 'PUT',
      url: 'https://dav.example.test/books/a.epub',
      headers: { 'If-None-Match': '*' },
      body,
    });
    expect(result.status).toBe(200);
    expect(new Uint8Array(result.body)).toEqual(new Uint8Array([0, 255, 128]));
    const [command, args] = host.invoke.mock.calls[0];
    expect(command).toBe('sync_provider_binary');
    expect(argsOf([command, args])).toEqual({
      kind: 'dropbox',
      session: 7,
      destination: '/Apps/minima',
      request: {
        method: 'PUT',
        url: 'https://dav.example.test/books/a.epub',
        headers: { 'If-None-Match': '*' },
        body: 'AP+A',
      },
    });
  });

  it('keeps no browser-preview branch and no removed caller-scoped command name', () => {
    const source = readFileSync(new URL('./native-http.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/\bisTauri\b/);
    const removed = [['sync', 'http', 'request'].join('_'), ['sync', 'binary', 'request'].join('_'), 'Sync' + 'Scope'];
    for (const name of removed) expect(source).not.toContain(name);
  });
});

describe('native response shape validation', () => {
  beforeEach(() => host.invoke.mockReset());

  it('forwards only the bounded JSON response fields', async () => {
    host.invoke.mockResolvedValueOnce({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: '{}',
      untrusted: 'RAW-PROVIDER-TEXT',
    });

    const response = await nativeHttpTransport(session).request({ method: 'GET', url: 'https://dav.example.test/books', headers: {} });

    expect(response).toEqual({ status: 200, headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(JSON.stringify(response)).not.toContain('RAW-PROVIDER-TEXT');
  });

  it('rejects a malformed JSON response instead of forwarding it', async () => {
    const cases: unknown[] = [
      null,
      'ok',
      { status: 200, headers: {}, body: 1 },
      { status: '200', headers: {}, body: '' },
      { status: 200, headers: [], body: '' },
      { status: 200, headers: { 'x-test': 1 }, body: '' },
      { headers: {}, body: '' },
    ];
    for (const value of cases) {
      host.invoke.mockResolvedValueOnce(value);
      await expect(
        nativeHttpTransport(session).request({ method: 'GET', url: 'https://dav.example.test/books', headers: {} }),
      ).rejects.toThrow('Invalid native response');
    }
  });

  it('rejects a malformed binary reply and keeps the publication bound', async () => {
    host.invoke.mockResolvedValueOnce({ status: 200, encoded: 42 });
    await expect(
      nativeBinaryTransport(session).request({ method: 'GET', url: 'https://dav.example.test/books/a.epub', headers: {} }),
    ).rejects.toThrow('Invalid native response');

    host.invoke.mockResolvedValueOnce({ status: 200, encoded: 'AP+A'.repeat(MAX_OVER_BOUND_CHUNKS) });
    await expect(
      nativeBinaryTransport(session).request({ method: 'GET', url: 'https://dav.example.test/books/a.epub', headers: {} }),
    ).rejects.toThrow('Invalid binary response size');
  });
});

/** Enough four-byte groups to exceed the 50 MiB publication ceiling once decoded. */
const MAX_OVER_BOUND_CHUNKS = Math.ceil((50 * 1024 * 1024) / 3) + 1;
