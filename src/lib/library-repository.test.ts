/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { LibraryService, metadataOf, type NativeLibrary, type LegacyLibrary } from './library-repository';
import type { BookRecord } from './model';
const record: BookRecord = { id: 'one', title: 'Book', author: 'Author', filename: 'book.epub', data: new Uint8Array([1,2,3]).buffer };
const legacy = (): LegacyLibrary => ({
  ids: vi.fn(async () => [record.id]),
  get: vi.fn(async () => record),
  save: vi.fn(async () => {}),
});
const native = (): NativeLibrary => ({
  list: vi.fn(async () => [metadataOf(record)]),
  read: vi.fn(async () => record.data as ArrayBuffer),
  importIfMissing: vi.fn(async () => {}),
  importLocal: vi.fn(async (): Promise<'imported' | 'duplicate'> => 'imported'),
  identities: vi.fn(async (): Promise<string[]> => []),
});
describe('library persistence', () => {
  it('never re-imports a legacy row whose identity native already knows but does not list', async () => {
    const browser = legacy();
    const sqlite = native();
    vi.mocked(sqlite.list).mockResolvedValue([]);
    vi.mocked(sqlite.identities).mockResolvedValue([record.id]);
    vi.mocked(sqlite.importIfMissing).mockRejectedValue(new Error('removed identity'));
    const service = new LibraryService(browser, sqlite);
    await expect(service.list()).resolves.toEqual([]);
    await expect(service.getMetadata(record.id)).resolves.toBeUndefined();
    expect(sqlite.importIfMissing).not.toHaveBeenCalled();
    expect(browser.get).not.toHaveBeenCalled();
  });
  it('does not migrate when the known identities cannot be read', async () => {
    const sqlite = native();
    vi.mocked(sqlite.list).mockResolvedValue([]);
    vi.mocked(sqlite.identities).mockRejectedValue(new Error('storage down'));
    await expect(new LibraryService(legacy(), sqlite).list()).rejects.toThrow('storage down');
    expect(sqlite.importIfMissing).not.toHaveBeenCalled();
  });
  it('lists only metadata in browser preview and reads bytes on demand', async () => {
    const browser = legacy();
    const service = new LibraryService(browser);
    expect(await service.list()).toEqual([metadataOf(record)]);
    expect(await service.read(record.id)).toEqual(record.data);
    await service.save(record);
    expect(browser.save).toHaveBeenCalledWith(record);
  });
  it('migrates only missing native entries, without deleting legacy data', async () => {
    const browser = legacy();
    const sqlite = native();
    vi.mocked(sqlite.list).mockResolvedValueOnce([]);
    const service = new LibraryService(browser, sqlite);
    expect(await service.list()).toEqual([metadataOf(record)]);
    expect(sqlite.importIfMissing).toHaveBeenCalledWith(record);
    expect(await service.list()).toEqual([metadataOf(record)]);
    expect(sqlite.importIfMissing).toHaveBeenCalledTimes(1);
    expect(browser.save).not.toHaveBeenCalled();
  });
  it('does not load existing EPUB bytes during native catalog listing', async () => {
    const browser = legacy();
    const sqlite = native();
    const service = new LibraryService(browser, sqlite);
    expect(await service.list()).toEqual([metadataOf(record)]);
    expect(browser.get).not.toHaveBeenCalled();
    expect(sqlite.read).not.toHaveBeenCalled();
    expect(await service.read(record.id)).toEqual(record.data);
    expect(sqlite.read).toHaveBeenCalledWith(record.id);
  });
  it('propagates migration failure without replacing data or silently falling back', async () => {
    const sqlite = native();
    vi.mocked(sqlite.list).mockResolvedValueOnce([]);
    vi.mocked(sqlite.importIfMissing).mockRejectedValueOnce(new Error('disk full'));
    await expect(new LibraryService(legacy(), sqlite).list()).rejects.toThrow('disk full');
  });
  describe('importLocal', () => {
    it('delegates to native and never touches the legacy store, even after a rejection', async () => {
      const browser = legacy();
      const sqlite = native();
      vi.mocked(sqlite.importLocal).mockResolvedValueOnce('duplicate');
      const service = new LibraryService(browser, sqlite);
      await expect(service.importLocal(record)).resolves.toBe('duplicate');
      vi.mocked(sqlite.importLocal).mockRejectedValueOnce(new Error('native down'));
      await expect(service.importLocal(record)).rejects.toThrow('native down');
      expect(sqlite.importLocal).toHaveBeenCalledTimes(2);
      for (const method of Object.values(browser)) expect(method).not.toHaveBeenCalled();
    });
    it('reports a browser duplicate without saving', async () => {
      const browser = legacy();
      await expect(new LibraryService(browser).importLocal(record)).resolves.toBe('duplicate');
      expect(browser.save).not.toHaveBeenCalled();
    });
    it('saves exactly one row for a new browser identity', async () => {
      const browser = legacy();
      vi.mocked(browser.ids).mockResolvedValue([]);
      await expect(new LibraryService(browser).importLocal(record)).resolves.toBe('imported');
      expect(browser.save).toHaveBeenCalledTimes(1);
      expect(browser.save).toHaveBeenCalledWith(record);
    });
    it('keeps save() delegating to importIfMissing natively', async () => {
      const sqlite = native();
      await new LibraryService(legacy(), sqlite).save(record);
      expect(sqlite.importIfMissing).toHaveBeenCalledWith(record);
      expect(sqlite.importLocal).not.toHaveBeenCalled();
    });
  });
});
