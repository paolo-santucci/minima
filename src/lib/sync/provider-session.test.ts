/* SPDX-License-Identifier: MPL-2.0 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke, isTauri: host.isTauri }));

import { SYNC_ERROR_CODES, status, syncSettings } from './provider-session';
import type {
  ProviderSession,
  SyncErrorCode,
  SyncSettingsSnapshot,
} from './provider-session';

const GONE_IN_PREVIEW = { status: 'unavailable', reason: 'browser-preview' } as const;

/**
 * Exhaustive switch over the shared union. The `never` assignment is a
 * compile-time assertion that the union and this switch cannot drift; the
 * runtime loop below proves every advertised code reaches a branch.
 */
function describeCode(code: SyncErrorCode): string {
  switch (code) {
    case 'invalid-destination':
      return 'invalid destination';
    case 'invalid-credential':
      return 'invalid credential';
    case 'invalid-app-key':
      return 'invalid app key';
    case 'invalid-request':
      return 'invalid request';
    case 'caller-authorization-rejected':
      return 'caller authorization rejected';
    case 'destination-mismatch':
      return 'destination mismatch';
    case 'stale-session':
      return 'stale session';
    case 'unapproved':
      return 'unapproved';
    case 'unverified':
      return 'unverified';
    case 'verification-failed':
      return 'verification failed';
    case 'inactive':
      return 'inactive';
    case 'credential-absent':
      return 'credential absent';
    case 'secure-storage-unavailable':
      return 'secure storage unavailable';
    case 'secure-storage-denied':
      return 'secure storage denied';
    case 'secure-storage-error':
      return 'secure storage error';
    case 'reauthorization-required':
      return 'reauthorization required';
    case 'webdav-folder-unusable':
      return 'webdav folder unusable';
    case 'provider-request-failed':
      return 'provider request failed';
    case 'authorization-in-progress':
      return 'authorization in progress';
    case 'authorization-denied':
      return 'authorization denied';
    case 'cancelled':
      return 'cancelled';
    case 'timed-out':
      return 'timed out';
    case 'port-unavailable':
      return 'port unavailable';
    case 'contention':
      return 'contention';
    case 'storage-error':
      return 'storage error';
    default: {
      const unhandled: never = code;
      return unhandled;
    }
  }
}

const session: ProviderSession = {
  kind: 'webdav',
  session: 7,
  destination: 'https://dav.example.test/books',
};
const snapshot: SyncSettingsSnapshot = { secureStorage: 'available', provider: null };

beforeEach(() => {
  host.invoke.mockReset();
  host.isTauri.mockReset();
});

describe('availability gate outside Tauri', () => {
  beforeEach(() => {
    host.isTauri.mockReturnValue(false);
  });

  it('reports the preview reason and performs no invoke', async () => {
    expect(status()).toEqual(GONE_IN_PREVIEW);

    const results = await Promise.all([
      syncSettings.read(),
      syncSettings.connect({
        kind: 'webdav',
        destination: 'https://dav.example.test/books',
        credential: { mode: 'bearer', token: 'SENTINEL-BEARER' },
      }),
      syncSettings.reauthorize({ kind: 'dropbox' }),
      syncSettings.cancel(),
      syncSettings.disconnect('dropbox'),
    ]);

    for (const result of results) expect(result).toEqual(GONE_IN_PREVIEW);
    expect(host.invoke).not.toHaveBeenCalled();
  });

  it('keeps the port to the five settings commands, not the request transports', () => {
    expect(Object.keys(syncSettings).sort()).toEqual([
      'cancel',
      'connect',
      'disconnect',
      'read',
      'reauthorize',
    ]);
  });
});

describe('rejection normalisation', () => {
  beforeEach(() => {
    host.isTauri.mockReturnValue(true);
  });

  it('fails closed with the generic error for every non-contract rejection', async () => {
    const rejections: unknown[] = [
      'boom',
      null,
      undefined,
      42,
      { code: 'made-up', message: 'provider said something' },
      { code: 'contention' },
      { code: 'contention', message: 42 },
      { message: 'raw provider text' },
      {},
    ];

    for (const rejection of rejections) {
      host.invoke.mockRejectedValueOnce(rejection);
      const result = await syncSettings.read();
      expect(result).toEqual({
        status: 'error',
        error: { code: 'provider-request-failed', message: 'The synchronization request failed.' },
      });
      expect(JSON.stringify(result)).not.toContain('provider said something');
      expect(JSON.stringify(result)).not.toContain('raw provider text');
    }
  });

  it('passes a native error through with only code and message', async () => {
    host.invoke.mockRejectedValueOnce({
      code: 'contention',
      message: 'Another change won.',
      token: 'SENTINEL-TOKEN',
      password: 'SENTINEL-PASSWORD',
    });

    const result = await syncSettings.read();

    expect(result).toEqual({
      status: 'error',
      error: { code: 'contention', message: 'Another change won.' },
    });
    expect(JSON.stringify(result)).not.toContain('SENTINEL');
  });

  it('accepts every code of the shared union unchanged', async () => {
    for (const code of SYNC_ERROR_CODES) {
      host.invoke.mockRejectedValueOnce({ code, message: 'Sanitized message.' });
      expect(await syncSettings.read()).toEqual({
        status: 'error',
        error: { code, message: 'Sanitized message.' },
      });
    }
  });
});

describe('command arguments on a mocked native host', () => {
  beforeEach(() => {
    host.isTauri.mockReturnValue(true);
  });

  it('reads the settings snapshot', async () => {
    host.invoke.mockResolvedValueOnce(snapshot);

    const result = await syncSettings.read();

    expect(host.invoke).toHaveBeenCalledWith('read_sync_settings');
    expect(result).toEqual({ status: 'ok', value: snapshot });
  });

  it('connects Dropbox without any credential field', async () => {
    host.invoke.mockResolvedValueOnce(session);

    const result = await syncSettings.connect({
      kind: 'dropbox',
      destination: '/Books',
      appKey: 'app-key',
    });

    expect(host.invoke).toHaveBeenCalledWith('connect_sync_provider', {
      input: { kind: 'dropbox', destination: '/Books', appKey: 'app-key' },
    });
    expect(result).toEqual({ status: 'ok', value: session });
  });

  it('connects WebDAV with the transient credential on its single transit', async () => {
    host.invoke.mockResolvedValueOnce(session);

    await syncSettings.connect({
      kind: 'webdav',
      destination: 'https://dav.example.test/books',
      credential: { mode: 'basic', username: 'reader', password: 'SENTINEL-PASSWORD' },
    });

    expect(host.invoke).toHaveBeenCalledWith('connect_sync_provider', {
      input: {
        kind: 'webdav',
        destination: 'https://dav.example.test/books',
        credential: { mode: 'basic', username: 'reader', password: 'SENTINEL-PASSWORD' },
      },
    });
  });

  it('reauthorizes and cancels with the documented commands', async () => {
    host.invoke.mockResolvedValueOnce(session);
    await syncSettings.reauthorize({
      kind: 'webdav',
      credential: { mode: 'bearer', token: 'SENTINEL-BEARER' },
    });
    expect(host.invoke).toHaveBeenLastCalledWith('reauthorize_sync_provider', {
      input: {
        kind: 'webdav',
        credential: { mode: 'bearer', token: 'SENTINEL-BEARER' },
      },
    });

    host.invoke.mockResolvedValueOnce({ cancelled: false });
    const result = await syncSettings.cancel();
    expect(host.invoke).toHaveBeenLastCalledWith('cancel_sync_connect');
    expect(result).toEqual({ status: 'ok', value: { cancelled: false } });
  });

  it('disconnects by provider kind', async () => {
    host.invoke.mockResolvedValueOnce(snapshot);

    const result = await syncSettings.disconnect('webdav');

    expect(host.invoke).toHaveBeenCalledWith('disconnect_sync_provider', { kind: 'webdav' });
    expect(result).toEqual({ status: 'ok', value: snapshot });
  });

  it('returns the native session without adding fields or credentials', async () => {
    host.invoke.mockResolvedValueOnce(session);

    const result = await syncSettings.connect({
      kind: 'webdav',
      destination: 'https://dav.example.test/books',
      credential: { mode: 'bearer', token: 'SENTINEL-BEARER' },
    });

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(Object.keys(result.value).sort()).toEqual(['destination', 'kind', 'session']);
  });

  it('never sends an authorization header or a request command', async () => {
    host.invoke.mockResolvedValue(session);
    await syncSettings.connect({ kind: 'dropbox', destination: '/Books', appKey: 'app-key' });
    await syncSettings.reauthorize({ kind: 'dropbox' });

    const commands = host.invoke.mock.calls.map(call => call[0]);
    expect(commands).not.toContain('sync_provider_request');
    expect(commands).not.toContain('sync_provider_binary');
    for (const [, args] of host.invoke.mock.calls) {
      const serialized = JSON.stringify(args).toLowerCase();
      expect(serialized).not.toContain('authorization');
    }
  });
});

describe('shared error union', () => {
  it('carries the 25 codes of spec §5.1 once each', () => {
    expect(SYNC_ERROR_CODES).toHaveLength(25);
    expect(new Set(SYNC_ERROR_CODES).size).toBe(25);
    expect(SYNC_ERROR_CODES).toContain('provider-request-failed');
    expect(SYNC_ERROR_CODES).toContain('storage-error');
  });

  it('maps each runtime code to an exhaustive switch branch', () => {
    for (const code of SYNC_ERROR_CODES) expect(describeCode(code)).not.toBe('');
  });
});
