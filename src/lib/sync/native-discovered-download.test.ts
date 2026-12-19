/* SPDX-License-Identifier: MPL-2.0 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';

const host = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  read: undefined as undefined | ((id: string) => Promise<ArrayBuffer | null>),
  transfer: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke, isTauri: () => true }));
vi.mock('../storage', () => ({
  nativeSelectedBookMaterializer: (read: (id: string) => Promise<ArrayBuffer | null>) => {
    host.read = read;
    return { transfer: host.transfer };
  },
}));

import { nativeDiscoveredDownload } from './native-coordinator';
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
