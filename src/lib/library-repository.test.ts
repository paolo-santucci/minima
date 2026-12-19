/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { LibraryService, browserLibraryStore, metadataOf, type BrowserLibrary, type LibraryStore } from './library-repository';
import type { BookRecord } from './model';
const record: BookRecord = { id: 'one', title: 'Book', author: 'Author', filename: 'book.epub', data: new Uint8Array([1,2,3]).buffer };
const UNENRICHED = { titleSort: null, authors: null, published: null, series: null, seriesIndex: null, language: null };
const entry = { ...metadataOf(record), ...UNENRICHED };
const browser = (): BrowserLibrary => ({
  ids: vi.fn(async () => [record.id]),
  get: vi.fn(async () => record),
  save: vi.fn(async () => {}),
});
const store = (): LibraryStore => ({
  list: vi.fn(async () => [entry]),
  read: vi.fn(async () => record.data as ArrayBuffer),
  importLocal: vi.fn(async (): Promise<'imported' | 'duplicate'> => 'imported'),
});
describe('library service', () => {
  it('lists and looks up metadata without loading EPUB bytes', async () => {
    const native = store();
    const service = new LibraryService(native);
    expect(await service.list()).toEqual([entry]);
    expect(await service.getMetadata(record.id)).toEqual(metadataOf(record));
    expect(await service.getMetadata('other')).toBeUndefined();
    expect(native.read).not.toHaveBeenCalled();
  });
  it('propagates store failures instead of reporting absence', async () => {
    const native = store();
    vi.mocked(native.list).mockRejectedValue(new Error('storage down'));
    vi.mocked(native.importLocal).mockRejectedValue(new Error('native down'));
    const service = new LibraryService(native);
    await expect(service.getMetadata(record.id)).rejects.toThrow('storage down');
    await expect(service.importLocal(record)).rejects.toThrow('native down');
  });
});
describe('library service metadata lookup', () => {
  it('returns exactly the four catalog keys of an enriched entry', async () => {
    const native = store();
    vi.mocked(native.list).mockResolvedValue([{
      ...entry,
      titleSort: 'Book, A',
      authors: [{ name: 'Author', sort: 'Author' }],
      published: '1813',
      series: 'Series',
      seriesIndex: 1,
      language: 'en',
    }]);
    const found = await new LibraryService(native).getMetadata(record.id);
    expect(Object.keys(found ?? {})).toEqual(['id', 'title', 'author', 'filename']);
  });
});
describe('library service metadata backfill', () => {
  it('drains the native store and reports the totals', async () => {
    const native = store();
    native.backfillMetadata = vi.fn()
      .mockResolvedValueOnce({ updated: 2, remaining: 1, failed: 0 })
      .mockResolvedValueOnce({ updated: 1, remaining: 0, failed: 0 });
    expect(await new LibraryService(native).backfillMetadata()).toEqual({ updated: 3, remaining: 0, failed: 0 });
    expect(native.backfillMetadata).toHaveBeenCalledTimes(2);
  });
  it('stops draining once cancelled', async () => {
    const native = store();
    let cancelled = false;
    native.backfillMetadata = vi.fn(async () => { cancelled = true; return { updated: 2, remaining: 5, failed: 0 }; });
    expect(await new LibraryService(native).backfillMetadata(() => cancelled)).toEqual({ updated: 2, remaining: 5, failed: 0 });
    expect(native.backfillMetadata).toHaveBeenCalledTimes(1);
  });
  it('does nothing and resolves undefined when the store has no backfill', async () => {
    expect(await new LibraryService(store()).backfillMetadata()).toBeUndefined();
    expect(await new LibraryService(browserLibraryStore(browser())).backfillMetadata()).toBeUndefined();
  });
  it('propagates a native failure', async () => {
    const native = store();
    native.backfillMetadata = vi.fn().mockRejectedValue(new Error('native down'));
    await expect(new LibraryService(native).backfillMetadata()).rejects.toThrow('native down');
  });
});
describe('browser preview library store', () => {
  it('lists only metadata and reads bytes on demand', async () => {
    const preview = browserLibraryStore(browser());
    expect(await preview.list()).toStrictEqual([entry]);
    expect(await preview.read(record.id)).toEqual(record.data);
  });
  it('rejects a read of an absent publication', async () => {
    const rows = browser();
    vi.mocked(rows.get).mockResolvedValue(undefined);
    await expect(browserLibraryStore(rows).read('absent')).rejects.toThrow('Publication not found');
  });
  it('reports a duplicate without saving', async () => {
    const rows = browser();
    await expect(browserLibraryStore(rows).importLocal(record)).resolves.toBe('duplicate');
    expect(rows.save).not.toHaveBeenCalled();
  });
  it('saves exactly one row for a new identity', async () => {
    const rows = browser();
    vi.mocked(rows.ids).mockResolvedValue([]);
    await expect(browserLibraryStore(rows).importLocal(record)).resolves.toBe('imported');
    expect(rows.save).toHaveBeenCalledTimes(1);
    expect(rows.save).toHaveBeenCalledWith(record);
  });
});
