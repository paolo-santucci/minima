/* SPDX-License-Identifier: MPL-2.0 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';

const host = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  read: undefined as undefined | ((id: string) => Promise<ArrayBuffer | null>),
  transfer: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: host.invoke,
  isTauri: () => true,
  Channel: class {
    constructor(readonly onmessage: (message: unknown) => void) {}
  },
}));
vi.mock('../storage', () => ({
  readerSessionGate: {},
  nativeUnknownBookPorts: () => undefined,
  nativeSelectedBookMaterializer: (read: (id: string) => Promise<ArrayBuffer | null>) => {
    host.read = read;
    return { transfer: host.transfer };
  },
}));

import { nativeCloudDownloadParts, nativeDiscoveredDownload } from './native-coordinator';
import { appendChange, emptyJournal, type Change } from './journal';
import { PersistentJournalRepository } from './persistent';
import { encodeBinary } from './native-http';
import type { ProviderSession } from './provider-session';
import type { SelectedBookTransferConfirmation } from './selected-book';

const session: ProviderSession = { kind: 'webdav', session: 9, destination: 'https://dav.example.test/books' };
const file = { path: 'Sub/book.epub', revision: '"e1"' };
const flow = { generation: () => 1, isCurrent: () => true };
const epub = new Uint8Array(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container/>'),
}));

async function sha256Of(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

beforeEach(() => {
  host.invoke.mockReset();
  host.transfer.mockReset();
  host.read = undefined;
});

describe('discovered download install composition', () => {
  it('reads the downloaded bytes for the reviewed book and nothing else', async () => {
    const id = await sha256Of(epub);
    host.invoke.mockImplementation(async (command) => {
      if (command === 'download_remote_file') {
        return { size: epub.length, sha256: id, bytes: encodeBinary(epub.slice().buffer) };
      }
      if (command === 'link_remote_file') return { status: 'linked' };
      throw new Error('unexpected command ' + command);
    });
    const confirmation: SelectedBookTransferConfirmation = {
      selection: { bookId: id, revision: 7, operationId: 'op', kind: 'download' },
      expected: { metadata: null, state: null, content: null, removed: false },
      flow,
    };
    let seen: { own: ArrayBuffer | null; other: ArrayBuffer | null } | undefined;
    host.transfer.mockImplementation(async () => {
      seen = { own: await host.read!(id), other: await host.read!('f'.repeat(64)) };
      return { status: 'outcome', outcome: { kind: 'applied', revision: 8 } };
    });
    const review = async () => ({
      kind: 'known' as const,
      value: { title: 'Book', author: 'Author', filename: 'book.epub', sources: [] },
      heads: ['op'],
      install: confirmation,
    });

    const result = await nativeDiscoveredDownload(session, review).open(file, flow);

    expect(result).toMatchObject({ kind: 'opened', bookId: id, parents: ['op'] });
    expect(host.transfer).toHaveBeenCalledWith(confirmation);
    expect(seen?.own && Array.from(new Uint8Array(seen.own))).toEqual(Array.from(epub));
    expect(seen?.other).toBeNull();
  });
});

describe('cloud download native parts', () => {
  const value = { title: 'Book', author: 'Author', filename: 'book.epub' };
  const options = { purpose: 'open' as const, transfer: 'transfer-0001', onProgress: () => {} };

  /** A verified download and a journal with no pending work; capture is pending per the catalog. */
  function downloadInvoke(id: string) {
    return async (command: string) => {
      if (command === 'download_remote_file') {
        return { size: epub.length, sha256: id, bytes: encodeBinary(epub.slice().buffer) };
      }
      if (command === 'read_sync_snapshot') return { revision: 3, document: null, pending: null };
      if (command === 'list_materialization_catalog') return { revision: 3, pendingCapture: true, items: [] };
      throw new Error('unexpected command ' + command);
    };
  }

  /** A journal holding one live head for `bookId`. */
  function observing(bookId: string) {
    const journal = appendChange(
      emptyJournal(), { kind: 'book', bookId, value }, '00000000-0000-4000-8000-000000000001', []);
    return vi.spyOn(PersistentJournalRepository.prototype, 'loadObserved')
      .mockResolvedValue({ revision: 3, journal, observed: {}, pending: false });
  }

  afterEach(() => { vi.restoreAllMocks(); });

  it('opens a listed file with the given options and reviews it against the journal', async () => {
    const id = await sha256Of(epub);
    host.invoke.mockImplementation(downloadInvoke(id));

    const result = await nativeCloudDownloadParts().openDiscovered(session, file, flow, id, options);

    expect(result).toEqual({ kind: 'deferred', reason: 'capture-pending' });
    const [command, args] = host.invoke.mock.calls[0];
    expect(command).toBe('download_remote_file');
    expect(args).toMatchObject({ session: 9, purpose: 'open', transfer: 'transfer-0001' });
    expect(args).toHaveProperty('progress');
  });

  it('refuses a listed file that is not the expected book before any review', async () => {
    host.invoke.mockImplementation(downloadInvoke(await sha256Of(epub)));

    const result = await nativeCloudDownloadParts()
      .openDiscovered(session, file, flow, 'f'.repeat(64), options);

    expect(result).toEqual({ kind: 'verification-failed' });
    expect(host.invoke).toHaveBeenCalledTimes(1);
  });

  it('installs an object through the reviewed guarded transfer', async () => {
    const id = await sha256Of(epub);
    observing(id);
    host.invoke.mockImplementation(async command =>
      command === 'read_reading_state_v2' ? null : { revision: 3, pendingCapture: false, items: [] });
    let read: ArrayBuffer | null = null;
    host.transfer.mockImplementation(async () => {
      read = await host.read!(id);
      return { status: 'outcome', outcome: { kind: 'applied', revision: 4 } };
    });

    const result = await nativeCloudDownloadParts().installObject(id, epub.slice().buffer, flow);

    expect(result).toMatchObject({ status: 'outcome', outcome: { kind: 'applied' } });
    expect(host.transfer).toHaveBeenCalledWith(expect.objectContaining({
      selection: expect.objectContaining({ bookId: id, kind: 'download' }), flow,
    }));
    expect(read && Array.from(new Uint8Array(read))).toEqual(Array.from(epub));
  });

  it('installs nothing for a book the journal does not hold', async () => {
    observing('a'.repeat(64));
    host.invoke.mockResolvedValue({ revision: 3, pendingCapture: false, items: [] });

    const result = await nativeCloudDownloadParts().installObject('b'.repeat(64), new ArrayBuffer(1), flow);

    expect(result).toEqual({ status: 'outcome', outcome: { kind: 'refused', reason: 'stale-review' } });
    expect(host.transfer).not.toHaveBeenCalled();
  });

  it('defers an object install while local changes await capture', async () => {
    observing('a'.repeat(64));
    host.invoke.mockResolvedValue({ revision: 3, pendingCapture: true, items: [] });

    const result = await nativeCloudDownloadParts().installObject('a'.repeat(64), new ArrayBuffer(1), flow);

    expect(result).toEqual({ status: 'outcome', outcome: { kind: 'deferred', reason: 'pending-capture' } });
    expect(host.transfer).not.toHaveBeenCalled();
  });

  it('appends a source through the persistent journal with the reviewed parents', async () => {
    const append = vi.spyOn(PersistentJournalRepository.prototype, 'appendBookSource')
      .mockResolvedValue('appended');
    const change: Change = { kind: 'book', bookId: 'a'.repeat(64), value };

    await expect(nativeCloudDownloadParts().appendSource(change, ['op'])).resolves.toBe('appended');

    expect(append).toHaveBeenCalledWith(change, ['op']);
  });
});
