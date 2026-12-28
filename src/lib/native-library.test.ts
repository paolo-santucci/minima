/* SPDX-License-Identifier: MPL-2.0 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookMetadata, BookRecord, LibraryEntry } from './model';
import { MAX_PUBLICATION_BYTES } from './sync/publications';
import { messageFor } from './sync/settings';

const host = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  isTauri: vi.fn<() => boolean>(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke, isTauri: host.isTauri }));

import { editBookMetadata, nativeCoverStore, nativeLibrary } from './native-library';
import { PublicationImportFailure } from './publication-import';

const BOOK: BookMetadata = {
  id: 'a'.repeat(64),
  title: 'Sample Book',
  author: 'Sample Author',
  filename: 'sample.epub',
};

const UNENRICHED = {
  titleSort: null,
  authors: null,
  published: null,
  series: null,
  seriesIndex: null,
  language: null,
};

const ENTRY: LibraryEntry = {
  ...BOOK,
  titleSort: 'Sample Book, The',
  authors: [{ name: 'Sample Author', sort: 'Author, Sample' }],
  published: '1813-01-28',
  series: 'Sample Series',
  seriesIndex: 1.5,
  language: 'en-GB',
};

const SENTINEL = 'SENTINEL SELECT * FROM books /home/private/file.epub private note';

function library() {
  const created = nativeLibrary();
  if (!created) throw new Error('native library unavailable');
  return created;
}

function idbSpy() {
  const open = vi.fn(() => {
    throw new Error('IndexedDB must not be accessed');
  });
  vi.stubGlobal('indexedDB', { open });
  return open;
}

async function rejection(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await promise;
  } catch (error) {
    if (typeof error === 'object' && error !== null) return error as Record<string, unknown>;
    throw new Error('rejection is not a typed error');
  }
  throw new Error('expected a rejection');
}

function assertSanitized(error: Record<string, unknown>, code: string): void {
  expect(error.code).toBe(code);
  expect(error.message).toBe(messageFor(code));
  expect(String(error.message)).not.toContain('SENTINEL');
}

beforeEach(() => {
  host.invoke.mockReset();
  host.isTauri.mockReset().mockReturnValue(true);
  vi.unstubAllGlobals();
});

describe('native library adapter', () => {
  it('is unavailable in browser preview without touching native or IndexedDB', () => {
    host.isTauri.mockReturnValue(false);
    const open = idbSpy();
    expect(nativeLibrary()).toBeUndefined();
    expect(host.invoke).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('validates the metadata list and never reads a publication body', async () => {
    const open = idbSpy();
    host.invoke.mockResolvedValueOnce([BOOK]);
    expect(await library().list()).toEqual([{ ...BOOK, ...UNENRICHED }]);
    expect(host.invoke).toHaveBeenLastCalledWith('list_library');
    expect(host.invoke.mock.calls.some(([command]) => command === 'read_publication')).toBe(false);
    expect(host.invoke.mock.calls.some(([command]) => command === 'read_publication_v2')).toBe(false);

    host.invoke.mockResolvedValueOnce([{ ...BOOK, id: 'not-a-fingerprint' }]);
    assertSanitized(await rejection(library().list()), 'storage-error');

    host.invoke.mockResolvedValueOnce([{ ...BOOK, title: SENTINEL, filename: 'book.txt' }]);
    assertSanitized(await rejection(library().list()), 'storage-error');

    host.invoke.mockRejectedValueOnce({ code: 'storage-error', message: SENTINEL });
    assertSanitized(await rejection(library().list()), 'storage-error');
    expect(open).not.toHaveBeenCalled();
  });

  it('round-trips an enriched row and reads a four-key row as unenriched', async () => {
    host.invoke.mockResolvedValueOnce([ENTRY, BOOK, { ...ENTRY, x: SENTINEL }]);
    const [full, bare, extra] = await library().list();
    expect(full).toStrictEqual(ENTRY);
    expect(bare).toStrictEqual({ ...BOOK, ...UNENRICHED });
    expect(extra).toStrictEqual(ENTRY);
  });

  it('copies only name and sort of an author', async () => {
    host.invoke.mockResolvedValueOnce([{ ...ENTRY, authors: [{ ...ENTRY.authors![0], x: SENTINEL }] }]);
    expect(await library().list()).toStrictEqual([ENTRY]);
  });

  it.each([
    ['titleSort', 'x'.repeat(4097)],
    ['titleSort', '   '],
    ['titleSort', 7],
    ['authors', Array.from({ length: 33 }, () => ({ name: 'A', sort: 'A' }))],
    ['authors', [{ name: 'A', sort: 'A' }, { name: 'B', sort: ' ' }]],
    ['authors', [{ name: 'x'.repeat(1025), sort: 'A' }]],
    ['authors', [null]],
    ['authors', []],
    ['authors', 'A'],
    ['published', '1813-13-99x'],
    ['published', 1813],
    ['series', 'x'.repeat(1025)],
    ['series', ''],
    ['seriesIndex', Number.NaN],
    ['seriesIndex', Number.POSITIVE_INFINITY],
    ['seriesIndex', '1'],
    ['language', 'en us'],
    ['language', 'x'.repeat(36)],
  ])('nulls an invalid %s (%j) alone', async (field, value) => {
    host.invoke.mockResolvedValueOnce([{ ...ENTRY, [field]: value }, ENTRY]);
    expect(await library().list()).toStrictEqual([{ ...ENTRY, [field]: null }, ENTRY]);
  });

  it('accepts enriched values at their bounds', async () => {
    const edge: LibraryEntry = {
      ...ENTRY,
      titleSort: 'x'.repeat(4096),
      authors: Array.from({ length: 32 }, () => ({ name: 'x'.repeat(1024), sort: 'x'.repeat(1024) })),
      published: '0101',
      series: 'x'.repeat(1024),
      seriesIndex: 0,
      language: 'x'.repeat(35),
    };
    host.invoke.mockResolvedValueOnce([edge]);
    expect(await library().list()).toStrictEqual([edge]);
  });

  it.each([{ id: 'bad' }, { filename: 'sample.txt' }])(
    'rejects the whole list for a row with a bad identity %j',
    async broken => {
      host.invoke.mockResolvedValueOnce([ENTRY, { ...ENTRY, title: SENTINEL, ...broken }]);
      assertSanitized(await rejection(library().list()), 'storage-error');
    },
  );

  it('preserves the publication read command while validating the raw bounded bytes', async () => {
    const bytes = new Uint8Array([0, 1, 255]).buffer;
    host.invoke.mockResolvedValueOnce(bytes);
    const result = await library().read(BOOK.id);
    expect(new Uint8Array(result)).toEqual(new Uint8Array([0, 1, 255]));
    expect(host.invoke).toHaveBeenLastCalledWith('read_publication', { id: BOOK.id });

    host.invoke.mockResolvedValueOnce('AP+A');
    assertSanitized(await rejection(library().read(BOOK.id)), 'storage-error');

    host.invoke.mockResolvedValueOnce(new ArrayBuffer(MAX_PUBLICATION_BYTES + 1));
    assertSanitized(await rejection(library().read(BOOK.id)), 'storage-error');

    host.invoke.mockRejectedValueOnce({ code: 'provider-request-failed', message: SENTINEL });
    assertSanitized(await rejection(library().read(BOOK.id)), 'provider-request-failed');

    host.invoke.mockRejectedValueOnce(SENTINEL);
    assertSanitized(await rejection(library().read(BOOK.id)), 'storage-error');
  });

  it('writes an edit of the metadata under the lease and validates the reply', async () => {
    const changes = { title: 'Edited', series: null };
    host.invoke.mockResolvedValueOnce({ outcome: 'applied' });
    await expect(editBookMetadata(BOOK.id, changes, 'lease')).resolves.toBe('applied');
    expect(host.invoke).toHaveBeenLastCalledWith('edit_book_metadata', { input: { leaseId: 'lease', bookId: BOOK.id, changes } });

    host.invoke.mockResolvedValueOnce({ outcome: SENTINEL });
    assertSanitized(await rejection(editBookMetadata(BOOK.id, changes, 'lease')), 'storage-error');
    host.invoke.mockRejectedValueOnce({ code: 'stale-session', message: SENTINEL });
    assertSanitized(await rejection(editBookMetadata(BOOK.id, changes, 'lease')), 'stale-session');
    host.invoke.mockClear();
    assertSanitized(await rejection(editBookMetadata(BOOK.id, changes, undefined)), 'invalid-request');
    expect(host.invoke).not.toHaveBeenCalled();
  });

  it('uses the additive v2 read adapter with {input} and validates its reply', async () => {
    const open = idbSpy();
    const bytes = new Uint8Array([1, 2, 3, 4]).buffer;
    host.invoke.mockResolvedValueOnce(bytes);
    const result = await library().readV2(BOOK.id);
    expect(new Uint8Array(result)).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(host.invoke).toHaveBeenLastCalledWith('read_publication_v2', {
      input: { bookId: BOOK.id },
    });
    expect(
      host.invoke.mock.calls.filter(([command]) => command === 'read_publication_v2'),
    ).toHaveLength(1);

    assertSanitized(
      await rejection(library().readV2(SENTINEL)),
      'invalid-request',
    );
    expect(host.invoke).toHaveBeenCalledTimes(1);

    host.invoke.mockResolvedValueOnce('not-binary');
    assertSanitized(await rejection(library().readV2(BOOK.id)), 'storage-error');

    host.invoke.mockResolvedValueOnce(new ArrayBuffer(0));
    assertSanitized(await rejection(library().readV2(BOOK.id)), 'storage-error');

    host.invoke.mockRejectedValueOnce({ code: 'invalid-request', message: SENTINEL });
    assertSanitized(await rejection(library().readV2(BOOK.id)), 'invalid-request');

    host.invoke.mockRejectedValueOnce({ code: 'unknown-code', message: SENTINEL });
    assertSanitized(await rejection(library().readV2(BOOK.id)), 'storage-error');
    expect(open).not.toHaveBeenCalled();
  });

  describe('importLocal', () => {
    const record: BookRecord = { ...BOOK, data: new Uint8Array([0, 255, 128]).buffer };

    it('sends the typed request and accepts only a strict status reply', async () => {
      const open = idbSpy();
      host.invoke.mockResolvedValueOnce({ status: 'imported' });
      await expect(library().importLocal(record)).resolves.toBe('imported');
      expect(host.invoke).toHaveBeenLastCalledWith('import_local_publication', {
        book: BOOK,
        encoded: 'AP+A',
      });
      host.invoke.mockResolvedValueOnce({ status: 'duplicate' });
      await expect(library().importLocal(record)).resolves.toBe('duplicate');
      expect(open).not.toHaveBeenCalled();
    });

    it.each([{}, { status: 1 }, { status: 'other' }, null, 'imported', undefined])(
      'rejects the malformed reply %j with a sanitized storage error',
      async reply => {
        host.invoke.mockResolvedValueOnce(reply);
        assertSanitized(await rejection(library().importLocal(record)), 'storage-error');
      },
    );

    it('rethrows a native import code as a typed PublicationImportFailure', async () => {
      host.invoke.mockRejectedValueOnce({ code: 'malformed', message: SENTINEL });
      const error = await library().importLocal(record).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PublicationImportFailure);
      expect((error as PublicationImportFailure).code).toBe('malformed');
      expect(String((error as Error).message)).not.toContain('SENTINEL');
    });

    it('sanitizes storage-error and unknown failures', async () => {
      host.invoke.mockRejectedValueOnce({ code: 'storage-error', message: SENTINEL });
      assertSanitized(await rejection(library().importLocal(record)), 'storage-error');
      host.invoke.mockRejectedValueOnce({ code: 'surprise', message: SENTINEL });
      assertSanitized(await rejection(library().importLocal(record)), 'storage-error');
      host.invoke.mockRejectedValueOnce(SENTINEL);
      assertSanitized(await rejection(library().importLocal(record)), 'storage-error');
    });

    it('refuses an invalid identity before any IPC', async () => {
      await rejection(library().importLocal({ ...record, id: 'not-hex' }));
      expect(host.invoke).not.toHaveBeenCalled();
    });
  });
});

describe('catalog metadata backfill', () => {
  it('sends the optional limit and validates the three counts', async () => {
    host.invoke.mockResolvedValue({ updated: 2, remaining: 5, failed: 1 });
    expect(await library().backfillMetadata()).toEqual({ updated: 2, remaining: 5, failed: 1 });
    expect(host.invoke).toHaveBeenLastCalledWith('backfill_catalog_metadata', {});
    await library().backfillMetadata(4);
    expect(host.invoke).toHaveBeenLastCalledWith('backfill_catalog_metadata', { limit: 4 });
  });

  it('treats a malformed reply as a sanitized storage error', async () => {
    for (const reply of [null, {}, { updated: -1, remaining: 0, failed: 0 }, { updated: 1, remaining: 'x', failed: 0 }]) {
      host.invoke.mockResolvedValueOnce(reply);
      assertSanitized(await rejection(library().backfillMetadata()), 'storage-error');
    }
  });

  it('keeps a typed native code and sanitizes anything else', async () => {
    host.invoke.mockRejectedValueOnce({
      code: 'caller-authorization-rejected',
      message: messageFor('caller-authorization-rejected'),
    });
    expect((await rejection(library().backfillMetadata())).code).toBe('caller-authorization-rejected');
    host.invoke.mockRejectedValueOnce(new Error(SENTINEL));
    assertSanitized(await rejection(library().backfillMetadata()), 'storage-error');
  });
});

describe('native cover store', () => {
  it('is unavailable in browser preview', () => {
    host.isTauri.mockReturnValue(false);
    expect(nativeCoverStore()).toBeUndefined();
  });

  it('writes and reads a thumbnail with the command wire names', async () => {
    const covers = nativeCoverStore()!;
    const image = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 1])], { type: 'image/jpeg' });
    host.invoke.mockResolvedValueOnce(null);
    await covers.write(BOOK.id, image);
    expect(host.invoke).toHaveBeenLastCalledWith('write_cover_thumbnail', {
      bookId: BOOK.id, thumbnail: { mime: 'image/jpeg', encoded: '/9j/AQ==' },
    });
    host.invoke.mockResolvedValueOnce({ mime: 'image/jpeg', encoded: '/9j/AQ==' });
    const read = await covers.read(BOOK.id);
    expect(host.invoke).toHaveBeenLastCalledWith('read_cover_thumbnail', { bookId: BOOK.id });
    expect(new Uint8Array(await read!.arrayBuffer())).toEqual(new Uint8Array([0xff, 0xd8, 0xff, 1]));
  });

  it('treats an absent or malformed reply as no thumbnail and never sends a bad id', async () => {
    const covers = nativeCoverStore()!;
    host.invoke.mockResolvedValueOnce(null);
    expect(await covers.read(BOOK.id)).toBeUndefined();
    host.invoke.mockResolvedValueOnce({ mime: 'text/html', encoded: SENTINEL });
    expect(await covers.read(BOOK.id)).toBeUndefined();
    host.invoke.mockClear();
    expect(await covers.read('../x')).toBeUndefined();
    await expect(covers.write('../x', new Blob(['x'], { type: 'image/jpeg' }))).rejects.toBeTruthy();
    expect(host.invoke).not.toHaveBeenCalled();
  });
});
