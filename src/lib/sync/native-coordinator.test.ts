/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  isTauri: vi.fn<() => boolean>(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke, isTauri: host.isTauri }));

import {
  nativeCataloguePorts,
  nativeCloudDownloadParts,
  nativeDiscoveredDownload,
  nativeForegroundPorts,
  nativeSelectedDownload,
  nativeSyncCoordinator,
} from './native-coordinator';
import { appendChange, emptyJournal } from './journal';
import { PreparationError } from './publications';
import type { ProviderSession } from './provider-session';
import { messageFor } from './settings';

const dropbox: ProviderSession = { kind: 'dropbox', session: 4, destination: '/Apps/minima' };
const webdav: ProviderSession = { kind: 'webdav', session: 9, destination: 'https://dav.example.test/books' };

/** Returns the recorded argument object, failing loudly when absent. */
function argsOf(call: readonly [string, Record<string, unknown>?] | undefined): Record<string, unknown> {
  if (!call || call.length < 2 || !call[1]) throw new Error('missing invocation arguments');
  return call[1];
}

/** Offline native double: an empty snapshot, a missing remote journal and
 * successful commits keep the composed cycle free of provider traffic. */
function offlineInvoke(command: string): Promise<unknown> {
  if (command === 'read_sync_snapshot') return Promise.resolve({ revision: 0, document: null, pending: null });
  if (command === 'commit_sync_snapshot') return Promise.resolve(true);
  return Promise.resolve({ status: 404, headers: {}, body: '' });
}

describe('native sync composition', () => {
  beforeEach(() => {
    host.invoke.mockReset();
    host.isTauri.mockReset().mockReturnValue(true);
  });

  it('composes both providers and selected downloads with a ProviderSession and no native traffic', () => {
    expect(nativeSyncCoordinator(dropbox)).toBeDefined();
    expect(nativeSyncCoordinator(webdav)).toBeDefined();
    expect(nativeSelectedDownload(dropbox)).toBeDefined();
    expect(nativeSelectedDownload(webdav)).toBeDefined();
    expect(host.invoke).not.toHaveBeenCalled();
  });

  it('routes a composed cycle through a header-free sync_provider_request', async () => {
    host.invoke.mockImplementation(offlineInvoke);
    const cycle = await nativeSyncCoordinator(webdav).run();
    expect(cycle).toEqual({ status: 'reconciled', captured: 0, result: { attempts: 1, uploaded: false, operationCount: 0 } });

    const providerCalls = host.invoke.mock.calls.filter(([command]) => command === 'sync_provider_request');
    // The v2 journal is read first; its absence triggers the read-only v1 upgrade read.
    expect(providerCalls).toHaveLength(2);
    const legacyRequest = argsOf(providerCalls[1] as [string, Record<string, unknown>]).request as { method: string; url: string };
    expect(legacyRequest).toMatchObject({ method: 'GET', url: 'https://dav.example.test/books/minima-journal-v1.json' });
    const [command, args] = providerCalls[0];
    expect(argsOf([command, args])).toEqual({
      kind: 'webdav',
      session: 9,
      destination: 'https://dav.example.test/books',
      request: {
        method: 'GET',
        url: 'https://dav.example.test/books/minima-journal-v2.json',
        headers: { Accept: 'application/json' },
      },
    });
    const headers = (argsOf([command, args]).request as { headers: Record<string, string> }).headers;
    expect(Object.keys(headers).map(name => name.toLowerCase())).not.toContain('authorization');
    expect(JSON.stringify(host.invoke.mock.calls)).not.toMatch(/authorization|bearer|password|token/i);
  });

  it('fails closed in browser preview instead of composing a session', () => {
    host.isTauri.mockReturnValue(false);
    expect(() => nativeSyncCoordinator(dropbox)).toThrow('Native sync unavailable');
    expect(() => nativeSelectedDownload(dropbox)).toThrow('Native sync unavailable');
    expect(host.invoke).not.toHaveBeenCalled();
  });
});

describe('discovered download composition', () => {
  const file = { path: 'Sub/book.epub', revision: '"e1"' };
  const review = async () => ({ kind: 'unknown' as const });
  const flow = { generation: () => 1, isCurrent: () => true };

  beforeEach(() => {
    host.invoke.mockReset();
    host.isTauri.mockReset().mockReturnValue(true);
  });

  it('is inert on construction and fails closed in the browser preview', () => {
    expect(nativeDiscoveredDownload(webdav, review)).toBeDefined();
    expect(host.invoke).not.toHaveBeenCalled();
    host.isTauri.mockReturnValue(false);
    expect(() => nativeDiscoveredDownload(webdav, review)).toThrow('Native sync unavailable');
    expect(host.invoke).not.toHaveBeenCalled();
  });

  it('opens through download_remote_file with the approved session and reports offline as a value', async () => {
    host.invoke.mockRejectedValue({ code: 'offline', message: 'native text' });
    const result = await nativeDiscoveredDownload(webdav, review).open(file, flow);
    expect(result).toEqual({ kind: 'offline', message: "This book isn't on this device yet. Connect to download it." });
    expect(host.invoke).toHaveBeenCalledTimes(1);
    const [command, args] = host.invoke.mock.calls[0];
    expect(command).toBe('download_remote_file');
    expect(args).toMatchObject({ kind: 'webdav', session: 9, destination: webdav.destination, ...file });
  });

  it('rejects a cancellation instead of returning it', async () => {
    host.invoke.mockRejectedValue({ code: 'cancelled', message: 'native text' });
    await expect(nativeDiscoveredDownload(dropbox, review).open(file, flow)).rejects.toMatchObject({ code: 'cancelled' });
  });
});

describe('caller-scoped transport removal', () => {
  const removed = [
    ['sync', 'http', 'request'].join('_'),
    ['sync', 'binary', 'request'].join('_'),
    'Sync' + 'Scope',
    'Sync' + 'Session',
  ];

  /** Recursively lists the TypeScript and Svelte sources under `dir`. */
  function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return sources(path);
      return entry.isFile() && /\.(ts|svelte)$/.test(entry.name) ? [path] : [];
    });
  }

  it('leaves no reference to the removed caller-scoped transport anywhere under src', () => {
    const srcRoot = fileURLToPath(new URL('../../', import.meta.url));
    const offenders = sources(srcRoot).filter(file => {
      const text = readFileSync(file, 'utf8');
      return removed.some(name => text.includes(name));
    });
    expect(offenders).toEqual([]);
  });
});

/* --- TASK-12: inert foreground composition and typed store boundary ----- */

const SCOPE = {
  configurationId: 'f'.repeat(32),
  kind: 'webdav' as const,
  destination: 'https://dav.example.test/books',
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

describe('foreground port composition', () => {
  beforeEach(() => {
    host.invoke.mockReset();
    host.isTauri.mockReset().mockReturnValue(true);
  });

  it('constructs inert ports and derives the exact correlation from the watermark', async () => {
    const ports = nativeForegroundPorts('9007199254740993');
    expect(host.invoke).not.toHaveBeenCalled();

    host.invoke.mockResolvedValueOnce({
      requestId: '9007199254740994',
      runId: 'foreground-9007199254740994',
      provider: webdav,
      scope: SCOPE,
      lastSuccess: null,
    });

    const ticket = await ports.acquisition.acquire(ports.nextRequestId());

    expect(host.invoke).toHaveBeenCalledWith('acquire_sync_session', {
      input: { requestId: '9007199254740994' },
    });
    expect(ticket.provider).toEqual(webdav);
    expect(ticket.scope).toEqual(SCOPE);
    expect(ports.nextRequestId()).toBe('9007199254740995');
  });

  it('drives the acquired session through the composed cycle with no settings read', async () => {
    host.invoke.mockImplementation(offlineInvoke);
    const ports = nativeForegroundPorts('0');

    const cycle = await ports.cycle(webdav).run({ checkpoint: () => {}, onCapture: () => {} });

    expect(cycle).toMatchObject({ status: 'reconciled', captured: 0 });
    const commands = host.invoke.mock.calls.map(call => call[0]);
    expect(commands).not.toContain('read_sync_settings');
    expect(commands).not.toContain('acquire_sync_session');
  });

  it('performs no command in preview and fails with the fixed runtime reason', async () => {
    host.isTauri.mockReturnValue(false);
    const ports = nativeForegroundPorts('0');
    expect(host.invoke).not.toHaveBeenCalled();

    const error = await rejection(ports.acquisition.acquire('1'));
    expect(error.code).toBe('runtime-unavailable');
    expect(host.invoke).not.toHaveBeenCalled();
  });
});

describe('typed journal-store boundary', () => {
  beforeEach(() => {
    host.invoke.mockReset();
    host.isTauri.mockReset().mockReturnValue(true);
  });

  it('normalises a raw rejection into the fixed storage error', async () => {
    host.invoke.mockImplementation(command => {
      if (command === 'sync_provider_request') return Promise.resolve({ status: 404, headers: {}, body: '' });
      if (command === 'read_sync_snapshot') return Promise.reject('database is locked: RAW-DB-TEXT');
      return Promise.resolve(true);
    });

    const error = await rejection(nativeSyncCoordinator(webdav).run());

    expect(error.code).toBe('storage-error');
    expect(error.message).toBe(messageFor('storage-error'));
    expect(String(error.message)).not.toContain('RAW-DB-TEXT');
  });

  it('substitutes the fixed storage sentence for an untrusted native message', async () => {
    host.invoke.mockImplementation(command => {
      if (command === 'sync_provider_request') return Promise.resolve({ status: 404, headers: {}, body: '' });
      if (command === 'read_sync_snapshot') {
        return Promise.reject({ code: 'storage-error', message: 'SENTINEL-DB-TEXT' });
      }
      return Promise.resolve(true);
    });

    const error = await rejection(nativeSyncCoordinator(webdav).run());

    expect(error.code).toBe('storage-error');
    expect(error.message).toBe(messageFor('storage-error'));
    expect(String(error.message)).not.toContain('SENTINEL-DB-TEXT');
  });

  it('passes a typed storage rejection through and rejects a malformed snapshot', async () => {
    host.invoke.mockImplementation(command => {
      if (command === 'sync_provider_request') return Promise.resolve({ status: 404, headers: {}, body: '' });
      if (command === 'read_sync_snapshot') {
        return Promise.reject({ code: 'storage-error', message: messageFor('storage-error') });
      }
      return Promise.resolve(true);
    });
    expect((await rejection(nativeSyncCoordinator(webdav).run())).code).toBe('storage-error');

    host.invoke.mockReset();
    host.invoke.mockImplementation(command => {
      if (command === 'sync_provider_request') return Promise.resolve({ status: 404, headers: {}, body: '' });
      if (command === 'read_sync_snapshot') return Promise.resolve({ revision: '0', document: null, pending: null });
      return Promise.resolve(true);
    });
    const malformed = await rejection(nativeSyncCoordinator(webdav).run());
    expect(malformed.code).toBe('storage-error');
    expect(malformed.message).toBe(messageFor('storage-error'));
  });

  it('verifies a newly referenced publication before any journal write', async () => {
    const bookId = 'a'.repeat(64);
    const document = JSON.stringify({
      version: 1,
      deviceId: '00000000-0000-4000-8000-000000000000',
      journal: {
        version: 1,
        operations: [
          {
            kind: 'book',
            bookId,
            id: '00000000-0000-4000-8000-000000000001',
            parents: [],
            value: { title: 'Book', author: 'Author', filename: 'book.epub' },
          },
        ],
      },
      observed: {},
    });
    host.invoke.mockImplementation(command => {
      if (command === 'read_sync_snapshot') {
        return Promise.resolve({ revision: 0, document, pending: null });
      }
      if (command === 'commit_sync_snapshot') return Promise.resolve(true);
      if (command === 'read_publication') {
        return Promise.reject({ code: 'provider-request-failed', message: 'fixed' });
      }
      return Promise.resolve({ status: 404, headers: {}, body: '' });
    });

    const error = await rejection(nativeSyncCoordinator(webdav).run({ checkpoint: () => {}, onCapture: () => {} }));

    expect(error).toBeInstanceOf(PreparationError);
    expect(error.code).toBe('provider-request-failed');
    const commands = host.invoke.mock.calls.map(call => call[0]);
    expect(commands).not.toContain('sync_provider_binary');
  });
});

/* --- TASK-15: one provider session composes listing, publication and fallback --- */

const complete = { status: 'complete', added: 0, changed: 0, removed: 0, pendingExtraction: 0 };
const control = { checkpoint: () => {}, onCapture: () => {} };
const heldId = 'b'.repeat(64);

/** A local document whose only book is held on this device and records one source file. */
function sourcedDocument(): string {
  const value = {
    title: 'Book', author: 'Author', filename: 'book.epub',
    sources: [{ path: 'Sub/book.epub', revision: '"e1"', size: 10 }],
  };
  const journal = appendChange(
    emptyJournal(), { kind: 'book', bookId: heldId, value }, '00000000-0000-4000-8000-000000000001', []);
  return JSON.stringify({ version: 1, deviceId: '00000000-0000-4000-8000-000000000000', journal, observed: {} });
}

/** A listed source file for the held book and an empty, writable remote folder. */
function listedInvoke(command: string, args?: Record<string, unknown>): Promise<unknown> {
  if (command === 'discover_remote_files') return Promise.resolve(complete);
  if (command === 'read_sync_snapshot') {
    return Promise.resolve({ revision: 0, document: sourcedDocument(), pending: null });
  }
  if (command === 'commit_sync_snapshot') return Promise.resolve(true);
  if (command === 'list_library') {
    return Promise.resolve([{
      id: heldId, title: 'Book', author: 'Author', filename: 'book.epub', titleSort: null, authors: null,
      published: null, series: null, seriesIndex: null, language: null,
    }]);
  }
  if (command === 'match_listed_sources') {
    return Promise.resolve([{ bookId: heldId, presence: 'listed', rows: [], objectConfirmed: false }]);
  }
  const request = args?.request as { method: string } | undefined;
  return Promise.resolve(request?.method === 'PUT'
    ? { status: 201, headers: { etag: '"1"' }, body: '' }
    : { status: 404, headers: {}, body: '' });
}

describe('discovering cycle composition', () => {
  beforeEach(() => {
    host.invoke.mockReset();
    host.isTauri.mockReset().mockReturnValue(true);
  });

  it('makes no command while constructing ports and coordinators', () => {
    const ports = nativeForegroundPorts('0');
    ports.cycle(webdav);
    ports.cycle(dropbox);
    nativeCloudDownloadParts().remote(webdav);
    nativeCataloguePorts(async () => {}).library(webdav);
    expect(host.invoke).not.toHaveBeenCalled();
  });

  it('lists with the acquired session before fetching the journal', async () => {
    host.invoke.mockImplementation(listedInvoke);

    const cycle = await nativeForegroundPorts('0').cycle(webdav).run(control);

    expect(host.invoke.mock.calls[0]).toEqual(
      ['discover_remote_files', { kind: 'webdav', session: 9, destination: webdav.destination }]);
    expect(host.invoke.mock.calls.map(([command]) => command)).toContain('sync_provider_request');
    expect(cycle.discovery).toMatchObject({ kind: 'listed', session: webdav, report: complete });
  });

  it('applies the publication policy to the publish and the fallback', async () => {
    host.invoke.mockImplementation(listedInvoke);

    const cycle = await nativeForegroundPorts('0').cycle(webdav).run(control);

    expect(cycle).toMatchObject({ status: 'reconciled', result: { preparation: { sourceBacked: 1 } } });
    expect(cycle.discovery).toMatchObject({ fallback: { uploaded: 0, failed: 0, remaining: 0 } });
    const commands = host.invoke.mock.calls.map(([command]) => command);
    expect(commands.filter(command => command === 'match_listed_sources')).toHaveLength(2);
    expect(commands).not.toContain('read_publication');
    expect(commands).not.toContain('sync_provider_binary');
  });

  it('cancels the run and the listing together', async () => {
    host.invoke.mockImplementation((command, args) => {
      if (command === 'cancel_sync_run') return Promise.resolve({ cancelRequested: true });
      if (command === 'cancel_remote_discovery') return Promise.resolve({ status: 'cancelling' });
      return listedInvoke(command, args);
    });
    const ports = nativeForegroundPorts('0');
    ports.cycle(webdav);

    await expect(ports.cancellation.cancel({ runId: 'foreground-1' })).resolves.toEqual({ cancelRequested: true });

    expect(host.invoke.mock.calls).toEqual([
      ['cancel_sync_run', { input: { runId: 'foreground-1' } }],
      ['cancel_remote_discovery', {}],
    ]);
  });

  it('keeps the run cancellation answer when cancelling the listing fails', async () => {
    host.invoke.mockImplementation(command => command === 'cancel_sync_run'
      ? Promise.resolve({ cancelRequested: true })
      : Promise.reject('RAW'));
    const ports = nativeForegroundPorts('0');
    ports.cycle(webdav);

    await expect(ports.cancellation.cancel({ requestId: '1' })).resolves.toEqual({ cancelRequested: true });
  });

  it('fails closed in the browser preview', () => {
    host.isTauri.mockReturnValue(false);
    expect(() => nativeForegroundPorts('0').cycle(webdav)).toThrow('Native sync unavailable');
    expect(() => nativeCloudDownloadParts()).toThrow('Native sync unavailable');
    expect(() => nativeCataloguePorts(async () => {}).library(webdav)).toThrow('Native sync unavailable');
    expect(host.invoke).not.toHaveBeenCalled();
  });
});
