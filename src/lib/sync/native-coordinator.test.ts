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

import { nativeSelectedDownload, nativeSyncCoordinator } from './native-coordinator';
import type { ProviderSession } from './provider-session';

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
    expect(providerCalls).toHaveLength(1);
    const [command, args] = providerCalls[0];
    expect(argsOf([command, args])).toEqual({
      kind: 'webdav',
      session: 9,
      destination: 'https://dav.example.test/books',
      request: {
        method: 'GET',
        url: 'https://dav.example.test/books/minima-journal-v1.json',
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
