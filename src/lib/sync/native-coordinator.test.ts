/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';

const host = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  // True from the start: storage.ts picks the native library when it is imported.
  isTauri: vi.fn<() => boolean>(() => true),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke, isTauri: host.isTauri }));

import {
  nativeCloudDownloadParts,
  nativeForegroundPorts,
  nativeSyncCoordinator,
} from './native-coordinator';
import { appendChange, emptyJournal } from './journal';
import { PreparationError } from './publications';
import type { ProviderSession } from './provider-session';
import { messageFor } from './settings';

const dropbox: ProviderSession = { kind: 'dropbox', session: 4, destination: '/Apps/minima' };
const webdav: ProviderSession = { kind: 'webdav', session: 9, destination: 'https://dav.example.test/books' };

/** The one book of the local library in the publication tests. */
const HELD_BOOK = {
  id: 'a'.repeat(64), title: 'Book', author: 'Author', filename: 'book.epub', titleSort: null, authors: null,
  published: null, series: null, seriesIndex: null, language: null,
};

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

  it('composes both providers with a ProviderSession and no native traffic', () => {
    expect(nativeSyncCoordinator(dropbox)).toBeDefined();
    expect(nativeSyncCoordinator(webdav)).toBeDefined();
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
    expect(host.invoke).not.toHaveBeenCalled();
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

  it('verifies a newly referenced publication of a held book before any journal write', async () => {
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
      if (command === 'list_library') return Promise.resolve([HELD_BOOK]);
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

  describe('the description of a held book', () => {
    const plain = JSON.stringify({
      version: 1,
      deviceId: '00000000-0000-4000-8000-000000000000',
      journal: { version: 1, operations: [{
        kind: 'book', bookId: HELD_BOOK.id, id: '00000000-0000-4000-8000-000000000001', parents: [],
        value: { title: 'Book', author: 'Author', filename: 'book.epub' },
      }] },
      observed: {},
    });
    const answering = (details: () => Promise<unknown>) => host.invoke.mockImplementation((command, args) => {
      if (command === 'read_sync_snapshot') return Promise.resolve({ revision: 0, document: plain, pending: null });
      if (command === 'commit_sync_snapshot') return Promise.resolve(true);
      if (command === 'list_library') return Promise.resolve([HELD_BOOK]);
      if (command === 'read_book_details') return details();
      if (command === 'read_publication') return Promise.reject({ code: 'provider-request-failed', message: 'fixed' });
      return Promise.resolve(args && { status: 404, headers: {}, body: '' });
    });
    const run = (control = { checkpoint: () => {}, onCapture: () => {} }) => rejection(nativeSyncCoordinator(webdav).run(control));
    const commits = () => host.invoke.mock.calls.filter(([command]) => command === 'commit_sync_snapshot').map(([, args]) => String(args?.document));

    it('enters the journal before the provider is read', async () => {
      answering(() => Promise.resolve({ title: 'Book', author: 'Author', titleSort: 'Book', series: 'Saga', seriesIndex: 2 }));
      await run();
      expect(commits()[0]).toContain('"series":"Saga"');
      const commands = host.invoke.mock.calls.map(([command]) => command);
      expect(commands.indexOf('commit_sync_snapshot')).toBeLessThan(commands.indexOf('sync_provider_request'));
    });

    it('does not stop the run when it cannot be read', async () => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      answering(() => Promise.reject({ code: 'storage-error', message: 'fixed' }));
      await run();
      expect(host.invoke.mock.calls.map(([command]) => command)).toContain('sync_provider_request');
      expect(logged).toHaveBeenCalledOnce();
      logged.mockRestore();
    });

    it('stops the run when the user cancels it', async () => {
      const cancelled = new Error('cancelled');
      let stop = false;
      answering(() => { stop = true; return Promise.resolve({ series: 'Saga' }); });
      expect(await run({ checkpoint: () => { if (stop) throw cancelled; }, onCapture: () => {} })).toBe(cancelled);
      expect(commits()).toEqual([]);
    });
  });

  it('publishes the journal without the object of a book this device does not hold', async () => {
    const document = JSON.stringify({
      version: 1,
      deviceId: '00000000-0000-4000-8000-000000000000',
      journal: { version: 1, operations: [{
        kind: 'book', bookId: 'a'.repeat(64), id: '00000000-0000-4000-8000-000000000001', parents: [],
        value: { title: 'Book', author: 'Author', filename: 'book.epub' },
      }] },
      observed: {},
    });
    host.invoke.mockImplementation((command, args) => {
      if (command === 'read_sync_snapshot') return Promise.resolve({ revision: 0, document, pending: null });
      if (command === 'commit_sync_snapshot') return Promise.resolve(true);
      if (command === 'list_library') return Promise.resolve([]);
      const request = args?.request as { method: string } | undefined;
      return Promise.resolve(request?.method === 'PUT'
        ? { status: 201, headers: { etag: '"1"' }, body: '' }
        : { status: 404, headers: {}, body: '' });
    });

    const cycle = await nativeSyncCoordinator(webdav).run({ checkpoint: () => {}, onCapture: () => {} });

    expect(cycle.status).toBe('reconciled');
    const commands = host.invoke.mock.calls.map(call => call[0]);
    expect(commands).not.toContain('read_publication');
    expect(commands).not.toContain('sync_provider_binary');
  });
});

/* --- one provider session composes the foreground cycle --- */

describe('foreground cycle composition', () => {
  beforeEach(() => {
    host.invoke.mockReset();
    host.isTauri.mockReset().mockReturnValue(true);
  });

  it('makes no command while constructing ports and coordinators', () => {
    const ports = nativeForegroundPorts('0');
    ports.cycle(webdav);
    ports.cycle(dropbox);
    nativeCloudDownloadParts().remote(webdav);
    expect(host.invoke).not.toHaveBeenCalled();
  });

  it('cancels through the run cancellation command alone', async () => {
    host.invoke.mockImplementation(command => command === 'cancel_sync_run'
      ? Promise.resolve({ cancelRequested: true })
      : Promise.reject('RAW'));
    const ports = nativeForegroundPorts('0');
    ports.cycle(webdav);

    await expect(ports.cancellation.cancel({ runId: 'foreground-1' })).resolves.toEqual({ cancelRequested: true });

    expect(host.invoke.mock.calls).toEqual([['cancel_sync_run', { input: { runId: 'foreground-1' } }]]);
  });

  it('fails closed in the browser preview', () => {
    host.isTauri.mockReturnValue(false);
    expect(() => nativeForegroundPorts('0').cycle(webdav)).toThrow('Native sync unavailable');
    expect(() => nativeCloudDownloadParts()).toThrow('Native sync unavailable');
    expect(host.invoke).not.toHaveBeenCalled();
  });
});

/* --- a tapped download with local edits still staged in the outbox --- */

describe('installing a downloaded book while local edits are staged', () => {
  const HEAD = '00000000-0000-4000-8000-000000000001';
  const LEASE = '00000000-0000-4000-8000-0000000000aa';
  const flow = { generation: () => 0, isCurrent: () => true };

  function epub(): ArrayBuffer {
    return new Uint8Array(zipSync({
      mimetype: [strToU8('application/epub+zip'), { level: 0 }],
      'META-INF/container.xml': strToU8('<container/>'),
    })).buffer;
  }

  /** The reading state of another, local book, as the native trigger stages it. */
  function readingEdit(sequence: number) {
    const id = sequence.toString(16).padStart(64, 'b');
    return {
      sequence, kind: 'state', bookId: id, capturedAt: '2026-12-26T22:00:00.000Z',
      payload: JSON.stringify({ id, cfi: 'epubcfi(/6/2!/4/' + sequence + ')', wordsPerMinute: 225, highlights: [] }),
    };
  }

  /** A native store that guards the install as `materialization_store.rs` does. */
  async function nativeStore(staged: number) {
    const bytes = epub();
    const bookId = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte =>
      byte.toString(16).padStart(2, '0')).join('');
    const journal = appendChange(emptyJournal(), {
      kind: 'book', bookId, value: { title: 'Cloud', author: 'Author', filename: 'cloud.epub' },
    }, HEAD, []);
    let document = JSON.stringify({
      version: 1, deviceId: '00000000-0000-4000-8000-000000000000', journal, observed: {},
    });
    let revision = 3;
    let sequence = 0;
    const outbox: ReturnType<typeof readingEdit>[] = [];
    const stage = () => { outbox.push(readingEdit(++sequence)); };
    for (let index = 0; index < staged; index++) stage();
    const hooks = { beforeInstall: () => {} };

    host.invoke.mockImplementation(async (command, args) => {
      switch (command) {
        case 'read_sync_snapshot': return { revision, document, pending: (args?.includePending && outbox[0]) || null };
        case 'commit_sync_snapshot':
          if (args?.revision !== revision) return false;
          document = args.document as string;
          revision += 1;
          if (outbox[0]?.sequence === args.acknowledge) outbox.shift();
          return true;
        case 'list_materialization_catalog': return { revision, pendingCapture: outbox.length > 0, items: [] };
        case 'list_library': return [];
        case 'read_reading_state_v2': return null;
        case 'acquire_book_lease': return { kind: 'acquired', leaseId: LEASE };
        case 'release_book_lease': return { released: true };
        case 'install_sync_content': {
          hooks.beforeInstall();
          const { revision: reviewed } = args?.input as { revision: number };
          if (reviewed !== revision) return { kind: 'deferred', reason: 'stale-revision' };
          if (outbox.length) return { kind: 'deferred', reason: 'pending-capture' };
          revision += 1;
          return { kind: 'applied', revision };
        }
        default: throw new Error('Unexpected native command: ' + command);
      }
    });
    return {
      hooks, stage,
      install: () => nativeCloudDownloadParts().installObject(bookId, bytes, flow),
      journal: () => (JSON.parse(document) as { journal: { operations: { kind: string }[] } }).journal,
      calls: (name: string) => host.invoke.mock.calls.filter(([command]) => command === name).length,
    };
  }

  beforeEach(() => {
    host.invoke.mockReset();
    host.isTauri.mockReset().mockReturnValue(true);
  });

  it('captures the edits of other books and installs, without a provider request', async () => {
    const store = await nativeStore(2);
    expect(await store.install()).toMatchObject({ status: 'outcome', outcome: { kind: 'applied' } });
    // The edits are kept for the next synchronization, not dropped.
    expect(store.journal().operations.filter(({ kind }) => kind === 'progress')).toHaveLength(2);
    expect(store.calls('sync_provider_request')).toBe(0);
  });

  it('drains more edits than one capture batch holds', async () => {
    const store = await nativeStore(130);
    expect(await store.install()).toMatchObject({ outcome: { kind: 'applied' } });
  });

  it('reviews again when an edit is staged between the review and the install', async () => {
    const store = await nativeStore(0);
    store.hooks.beforeInstall = () => {
      store.hooks.beforeInstall = () => {};
      store.stage();
    };
    expect(await store.install()).toMatchObject({ outcome: { kind: 'applied' } });
    expect(store.calls('install_sync_content')).toBe(2);
  });

  it('gives up after a bounded number of reviews when edits keep arriving', async () => {
    const store = await nativeStore(0);
    store.hooks.beforeInstall = store.stage;
    expect(await store.install()).toEqual({
      status: 'outcome', outcome: { kind: 'deferred', reason: 'pending-capture' },
    });
    expect(store.calls('install_sync_content')).toBe(3);
  });
});
