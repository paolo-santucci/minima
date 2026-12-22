/* SPDX-License-Identifier: MPL-2.0 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke, isTauri: host.isTauri }));

import {
  DISCLOSURE_CATEGORIES,
  SYNC_ERROR_CODES,
  admissionRequestIds,
  status,
  syncForeground,
  syncSettings,
} from './provider-session';
import type {
  AcquiredRun,
  FinishResult,
  ProviderSession,
  SyncErrorCode,
  SyncSettingsSnapshot,
} from './provider-session';
import { messageFor } from './settings';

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
    case 'offline':
      return 'offline';
    case 'journal-contention':
      return 'journal contention';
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
    case 'library-too-large':
      return 'library too large';
    case 'range-unsupported':
      return 'range unsupported';
    case 'revision-changed':
      return 'revision changed';
    case 'remote-file-gone':
      return 'remote file gone';
    case 'invalid-remote-path':
      return 'invalid remote path';
    case 'runtime-unavailable':
      return 'runtime unavailable';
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
      { code: 'contention', message: 'x'.repeat(257) },
      { code: 'contention', message: 'line\nbreak' },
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

  it('keeps a known code and substitutes its fixed sentence, never the native text', async () => {
    host.invoke.mockRejectedValueOnce({
      code: 'contention',
      message: 'Another change won.',
      token: 'SENTINEL-TOKEN',
      password: 'SENTINEL-PASSWORD',
    });

    const result = await syncSettings.read();

    expect(result).toEqual({
      status: 'error',
      error: { code: 'contention', message: messageFor('contention') },
    });
    expect(JSON.stringify(result)).not.toContain('Another change won.');
    expect(JSON.stringify(result)).not.toContain('SENTINEL');
  });

  it('discards an untrusted message for every known code', async () => {
    for (const code of SYNC_ERROR_CODES) {
      host.invoke.mockRejectedValueOnce({
        code,
        message: 'SENTINEL-NATIVE-BODY: token=secret path=/home/private',
      });
      expect(await syncSettings.read()).toEqual({
        status: 'error',
        error: { code, message: messageFor(code) },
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
  it('carries the 33 codes of spec §5.1', () => {
    expect(SYNC_ERROR_CODES).toHaveLength(33);
    expect(new Set(SYNC_ERROR_CODES).size).toBe(33);
    expect(SYNC_ERROR_CODES).toContain('provider-request-failed');
    expect(SYNC_ERROR_CODES).toContain('storage-error');
  });

  it('maps each runtime code to an exhaustive switch branch', () => {
    for (const code of SYNC_ERROR_CODES) expect(describeCode(code)).not.toBe('');
  });
});

/* --- TASK-12: runtime-validated foreground adapters --------------------- */

const SCOPE = {
  configurationId: 'f'.repeat(32),
  kind: 'webdav' as const,
  destination: 'https://dav.example.test/books',
};

const COMPLETION = { scope: SCOPE, completedAt: '2026-12-12T11:00:00.123Z' };

const RUN: AcquiredRun = {
  requestId: '7',
  runId: 'foreground-7',
  provider: session,
  scope: SCOPE,
  lastSuccess: COMPLETION,
};

/** Returns the rejection value, failing the test when the promise resolves. */
async function rejection(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await promise;
  } catch (error) {
    if (typeof error === 'object' && error !== null) return error as Record<string, unknown>;
    throw new Error('rejection is not a typed error');
  }
  throw new Error('expected a rejection');
}

const GENERIC = {
  code: 'provider-request-failed',
  message: 'The synchronization request failed.',
};

/** The sanitized sentence a foreground adapter uses for an unusable reply. */
const FOREGROUND_GENERIC = {
  code: 'provider-request-failed',
  message: messageFor('provider-request-failed'),
};

describe('foreground command ports', () => {
  beforeEach(() => host.isTauri.mockReturnValue(true));

  it('acquires with the caller-known correlation only', async () => {
    host.invoke.mockResolvedValueOnce(RUN);

    const run = await syncForeground.acquire('7');

    expect(host.invoke).toHaveBeenCalledWith('acquire_sync_session', { input: { requestId: '7' } });
    expect(run).toEqual(RUN);
  });

  it('cancels by ticket or by correlation', async () => {
    host.invoke.mockResolvedValue({ cancelRequested: true });

    expect(await syncForeground.cancel({ runId: 'foreground-7' })).toEqual({
      cancelRequested: true,
    });
    expect(host.invoke).toHaveBeenLastCalledWith('cancel_sync_run', {
      input: { runId: 'foreground-7' },
    });

    await syncForeground.cancel({ requestId: '7' });
    expect(host.invoke).toHaveBeenLastCalledWith('cancel_sync_run', {
      input: { requestId: '7' },
    });
  });

  it('finalizes with the reached terminal only', async () => {
    host.invoke.mockResolvedValueOnce({ terminal: 'reconciled', lastSuccess: COMPLETION });
    expect(
      await syncForeground.finish({ runId: 'foreground-7', terminal: 'reconciled' }),
    ).toEqual({ terminal: 'reconciled', lastSuccess: COMPLETION });
    expect(host.invoke).toHaveBeenLastCalledWith('finish_sync_run', {
      input: { runId: 'foreground-7', terminal: 'reconciled' },
    });

    host.invoke.mockResolvedValueOnce({ terminal: 'stale' });
    expect(await syncForeground.finish({ requestId: '7', terminal: 'failed' })).toEqual({
      terminal: 'stale',
    });
    expect(host.invoke).toHaveBeenLastCalledWith('finish_sync_run', {
      input: { requestId: '7', terminal: 'failed' },
    });
  });

  it('performs no command in browser preview and fails with the runtime reason', async () => {
    host.isTauri.mockReturnValue(false);

    for (const promise of [
      syncForeground.acquire('1'),
      syncForeground.cancel({ runId: 'foreground-1' }),
      syncForeground.finish({ requestId: '1', terminal: 'failed' }),
    ]) {
      expect(await rejection(promise)).toMatchObject({ code: 'runtime-unavailable' });
    }
    expect(host.invoke).not.toHaveBeenCalled();
  });

  it('normalises a native rejection to a fixed sentence without trusting raw text', async () => {
    host.invoke.mockRejectedValueOnce({ code: 'offline', message: 'SENTINEL-PROVIDER-BODY' });
    const known = await rejection(syncForeground.acquire('1'));
    expect(known).toMatchObject({ code: 'offline', message: messageFor('offline') });
    expect(String(known.message)).not.toContain('SENTINEL');

    host.invoke.mockRejectedValueOnce('raw storage text');
    const coerced = await rejection(syncForeground.acquire('1'));
    expect(coerced).toMatchObject(FOREGROUND_GENERIC);
    expect(String(coerced.message)).not.toContain('raw storage text');
  });
});

describe('successful foreground shapes are decoded exactly', () => {
  beforeEach(() => host.isTauri.mockReturnValue(true));

  it('accepts 1- and 128-character ids and a 64-character timestamp', async () => {
    const longest = 'b'.repeat(128);
    const timestamp = `2026-12-12T11:00:00.${'1'.repeat(43)}Z`;
    expect(timestamp).toHaveLength(64);
    const run: AcquiredRun = {
      requestId: '1',
      runId: longest,
      provider: session,
      scope: { ...SCOPE, configurationId: 'c' },
      lastSuccess: { scope: { ...SCOPE, configurationId: 'c' }, completedAt: timestamp },
    };
    host.invoke.mockResolvedValueOnce(run);

    expect(await syncForeground.acquire('1')).toEqual(run);
  });

  it('rejects a malformed ticket with the fixed generic failure', async () => {
    const cases: ReadonlyArray<readonly [string, unknown]> = [
      ['null', null],
      ['not an object', 'run'],
      ['numeric request id', { ...RUN, requestId: 7 }],
      ['zero request id', { ...RUN, requestId: '0' }],
      ['leading-zero request id', { ...RUN, requestId: '07' }],
      ['empty run id', { ...RUN, runId: '' }],
      ['129-character run id', { ...RUN, runId: 'b'.repeat(129) }],
      ['control character in run id', { ...RUN, runId: 'run\u0000' }],
      ['empty configuration id', { ...RUN, scope: { ...SCOPE, configurationId: '' } }],
      ['129-character configuration id', { ...RUN, scope: { ...SCOPE, configurationId: 'c'.repeat(129) } }],
      ['unsafe session integer', { ...RUN, provider: { ...session, session: 2 ** 53 } }],
      ['negative session', { ...RUN, provider: { ...session, session: -1 } }],
      ['fractional session', { ...RUN, provider: { ...session, session: 1.5 } }],
      ['unknown provider kind', { ...RUN, provider: { ...session, kind: 'ftp' } }],
      ['empty destination', { ...RUN, provider: { ...session, destination: '' } }],
      ['control character in destination', { ...RUN, provider: { ...session, destination: 'https://dav\u0000' } }],
      ['missing completion scope', { ...RUN, lastSuccess: { completedAt: COMPLETION.completedAt } }],
      ['overlong completion timestamp', { ...RUN, lastSuccess: { scope: SCOPE, completedAt: `${COMPLETION.completedAt}${'0'.repeat(64)}` } }],
      ['non-RFC3339 completion timestamp', { ...RUN, lastSuccess: { scope: SCOPE, completedAt: 'yesterday' } }],
    ];

    for (const [label, value] of cases) {
      host.invoke.mockResolvedValueOnce(value);
      const error = await rejection(syncForeground.acquire('7'));
      expect(error, label).toMatchObject(FOREGROUND_GENERIC);
    }
  });

  it('rejects a ticket that echoes a different admission correlation', async () => {
    host.invoke.mockResolvedValueOnce({ ...RUN, requestId: '8' });

    expect(await rejection(syncForeground.acquire('7'))).toMatchObject(FOREGROUND_GENERIC);
  });

  it('rejects a malformed finish or cancel reply instead of inventing a result', async () => {    const finishes: ReadonlyArray<readonly [string, unknown]> = [
      ['unknown terminal', { terminal: 'made-up' }],
      ['reconciled without a completion', { terminal: 'reconciled' }],
      ['null reply', null],
      ['non-string terminal', { terminal: 1 }],
    ];
    for (const [label, value] of finishes) {
      host.invoke.mockResolvedValueOnce(value);
      const error = await rejection(syncForeground.finish({ runId: 'foreground-7', terminal: 'reconciled' }));
      expect(error, label).toMatchObject(FOREGROUND_GENERIC);
    }

    for (const value of [null, { cancelRequested: 'yes' }, { cancelRequested: 1 }]) {
      host.invoke.mockResolvedValueOnce(value);
      expect(await rejection(syncForeground.cancel({ runId: 'foreground-7' }))).toMatchObject(FOREGROUND_GENERIC);
    }
  });
});

describe('settings snapshot decoding', () => {
  beforeEach(() => host.isTauri.mockReturnValue(true));

  it('decodes consent, completion and the admission watermark exactly', async () => {
    const consent = {
      destination: SCOPE.destination,
      disclosureVersion: 4,
      categories: [...DISCLOSURE_CATEGORIES],
    };
    const snapshot = {
      secureStorage: 'available',
      provider: {
        kind: 'webdav',
        destination: SCOPE.destination,
        verification: 'verified',
        active: true,
        appKey: null,
        webdavAuthMode: 'basic',
        credentialPresent: true,
      },
      consent,
      lastSuccess: COMPLETION,
      admissionWatermark: '7',
    };
    host.invoke.mockResolvedValueOnce(snapshot);

    expect(await syncSettings.read()).toEqual({ status: 'ok', value: snapshot });
  });

  it('keeps absent optional fields absent instead of fabricating them', async () => {
    const snapshot: SyncSettingsSnapshot = { secureStorage: 'unavailable', provider: null };
    host.invoke.mockResolvedValueOnce(snapshot);

    const result = await syncSettings.read();
    expect(result).toEqual({ status: 'ok', value: snapshot });
    if (result.status !== 'ok') return;
    expect(Object.hasOwn(result.value, 'consent')).toBe(false);
    expect(Object.hasOwn(result.value, 'admissionWatermark')).toBe(false);
  });

  it('rejects a malformed snapshot with the fixed generic failure', async () => {
    const cases: ReadonlyArray<readonly [string, unknown]> = [
      ['null', null],
      ['missing provider key', { secureStorage: 'available' }],
      ['unknown secure storage', { secureStorage: 'maybe', provider: null }],
      ['incomplete provider record', { secureStorage: 'available', provider: { kind: 'webdav' } }],
      ['non-canonical watermark', { secureStorage: 'available', provider: null, admissionWatermark: '07' }],
      ['numeric watermark', { secureStorage: 'available', provider: null, admissionWatermark: 7 }],
      ['short consent category tuple', { secureStorage: 'available', provider: null, consent: { destination: 'x', disclosureVersion: 4, categories: ['library-metadata'] } }],
      ['reordered categories', { secureStorage: 'available', provider: null, consent: { destination: 'x', disclosureVersion: 4, categories: [...DISCLOSURE_CATEGORIES].reverse() } }],
      ['version 4 with the previous four-category tuple', { secureStorage: 'available', provider: null, consent: { destination: 'x', disclosureVersion: 4, categories: DISCLOSURE_CATEGORIES.slice(0, 4) } }],
      ['version 4 with an extra sixth category', { secureStorage: 'available', provider: null, consent: { destination: 'x', disclosureVersion: 4, categories: [...DISCLOSURE_CATEGORIES, 'extra-category'] } }],
      ['version 4 with one swapped pair', { secureStorage: 'available', provider: null, consent: { destination: 'x', disclosureVersion: 4, categories: ['highlights-and-notes', 'library-metadata', ...DISCLOSURE_CATEGORIES.slice(2)] } }],
      ['version 4 with a duplicated category', { secureStorage: 'available', provider: null, consent: { destination: 'x', disclosureVersion: 4, categories: [...DISCLOSURE_CATEGORIES.slice(0, 4), 'referenced-epub-files'] } }],
      ['version 3 with the five previous categories', { secureStorage: 'available', provider: null, consent: { destination: 'x', disclosureVersion: 3, categories: [...DISCLOSURE_CATEGORIES.slice(0, 4), 'remote-library-discovery'] } }],
      ['version 2 with the five categories', { secureStorage: 'available', provider: null, consent: { destination: 'x', disclosureVersion: 2, categories: [...DISCLOSURE_CATEGORIES] } }],
      ['version 1', { secureStorage: 'available', provider: null, consent: { destination: 'x', disclosureVersion: 1, categories: [...DISCLOSURE_CATEGORIES] } }],
      ['malformed completion', { secureStorage: 'available', provider: null, lastSuccess: { scope: SCOPE } }],
    ];

    for (const [label, value] of cases) {
      host.invoke.mockResolvedValueOnce(value);
      expect(await syncSettings.read(), label).toEqual({ status: 'error', error: GENERIC });
    }
  });
});

describe('caller-known admission correlation', () => {
  it('advances above the native watermark as an exact u64 decimal string', () => {
    expect(admissionRequestIds('0')()).toBe('1');
    const beyondSafeInteger = admissionRequestIds('9007199254740993');
    expect(beyondSafeInteger()).toBe('9007199254740994');
    expect(beyondSafeInteger()).toBe('9007199254740995');
    expect(admissionRequestIds('18446744073709551614')()).toBe('18446744073709551615');
  });

  it('rejects a non-canonical or overflowing watermark instead of fabricating an id', () => {
    for (const invalid of ['', '00', '01', ' 1', '1 ', '-1', '1e3', 'z'.repeat(20), '18446744073709551616', '123456789012345678901']) {
      expect(() => admissionRequestIds(invalid), invalid).toThrow();
    }
    const error = (() => {
      try {
        admissionRequestIds('18446744073709551615')();
      } catch (caught) {
        return caught as Record<string, unknown>;
      }
      throw new Error('expected an exhausted correlation to be rejected');
    })();
    expect(error.code).toBe('invalid-request');
  });
});

describe('connect disclosure', () => {
  beforeEach(() => host.isTauri.mockReturnValue(true));

  it('sends the exact disclosed categories on the setup request', async () => {
    host.invoke.mockResolvedValueOnce(session);

    await syncSettings.connect({
      kind: 'webdav',
      destination: SCOPE.destination,
      credential: { mode: 'bearer', token: 'SENTINEL-BEARER' },
      consent: {
        destination: SCOPE.destination,
        disclosureVersion: 4,
        categories: DISCLOSURE_CATEGORIES,
      },
    });

    expect(host.invoke).toHaveBeenCalledWith('connect_sync_provider', {
      input: {
        kind: 'webdav',
        destination: SCOPE.destination,
        credential: { mode: 'bearer', token: 'SENTINEL-BEARER' },
        consent: {
          destination: SCOPE.destination,
          disclosureVersion: 4,
          categories: [...DISCLOSURE_CATEGORIES],
        },
      },
    });
  });

  it('exposes the native disclosure tuple in its only accepted order', () => {
    expect([...DISCLOSURE_CATEGORIES]).toEqual([
      'library-metadata',
      'highlights-and-notes',
      'per-device-progress',
      'referenced-epub-files',
      'book-covers',
    ]);
  });
});
