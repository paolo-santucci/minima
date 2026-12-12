/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import type { BookRecord } from '../model';
import { LibraryService, metadataOf } from '../library-repository';
import { ReaderSessionGate } from './inactive-highlights';
import type { BookProjection } from './book-materialization';
import { SelectedBookMaterializer } from './selected-book';

const id = 'a'.repeat(64);
const record: BookRecord = {id,title:'Legacy',author:'Author',filename:'book.epub',data:new ArrayBuffer(1)};
const canonical = {...metadataOf(record),title:'Native'};
const downloaded: BookProjection = {kind:'download',book:canonical,observedOperation:'remote-op'};

function fixture(legacy?: BookRecord, existing = false) {
  const browser = {ids:vi.fn(async () => [id]),get:vi.fn(async (_id:string) => legacy),save:vi.fn(async () => {})};
  const sqlite = {
    list:vi.fn(async () => existing ? [canonical] : []),
    read:vi.fn(async () => new ArrayBuffer(1)),
    importIfMissing:vi.fn(async (_book:BookRecord) => {}),
  };
  const journal = {downloadBook:vi.fn(async (_id:string, read:(id:string) => Promise<ArrayBuffer | null>): Promise<BookProjection | null> => {
    await read(_id);
    return downloaded;
  })};
  const read = vi.fn(async (_id:string) => new ArrayBuffer(1));
  const gate = new ReaderSessionGate();
  const materializer = new SelectedBookMaterializer(gate,new LibraryService(browser,sqlite),journal,read);
  return {browser,sqlite,journal,read,gate,materializer};
}

describe('explicit selected publication download', () => {
  it('uses native metadata without consulting legacy bytes or remote storage', async () => {
    const f = fixture(record,true);
    expect(await f.materializer.download(id)).toEqual({status:'already-local',book:canonical});
    expect(f.browser.get).not.toHaveBeenCalled();
    expect(f.journal.downloadBook).not.toHaveBeenCalled();
    expect(f.read).not.toHaveBeenCalled();
  });
  it('migrates only the selected legacy book and reloads canonical metadata', async () => {
    const f = fixture(record);
    f.sqlite.list.mockResolvedValueOnce([]).mockResolvedValueOnce([canonical]);
    expect(await f.materializer.download(id)).toEqual({status:'already-local',book:canonical});
    expect(f.sqlite.importIfMissing).toHaveBeenCalledWith(record);
    expect(f.browser.ids).not.toHaveBeenCalled();
    expect(f.journal.downloadBook).not.toHaveBeenCalled();
    expect(f.read).not.toHaveBeenCalled();
  });
  it('invokes the guarded download only for genuine local absence', async () => {
    const f = fixture();
    expect(await f.materializer.download(id)).toEqual({status:'projected',projection:downloaded});
    expect(f.browser.get).toHaveBeenCalledWith(id);
    expect(f.journal.downloadBook).toHaveBeenCalledWith(id,f.read);
    expect(f.read).toHaveBeenCalledWith(id);
    expect(f.sqlite.importIfMissing).not.toHaveBeenCalled();
  });
  it('forwards a catalog-bound request through the migration-aware gate', async () => {
    const f = fixture();
    const selection = {bookId:id,revision:7,operationId:'remote-op'};
    expect(await f.materializer.download(id,selection)).toEqual({status:'projected',projection:downloaded});
    expect(f.journal.downloadBook).toHaveBeenCalledWith(id,f.read,selection);
  });
  it('propagates migration failure without contacting the provider', async () => {
    const f = fixture(record);
    f.sqlite.importIfMissing.mockRejectedValueOnce(new Error('disk full'));
    await expect(f.materializer.download(id)).rejects.toThrow('disk full');
    expect(f.journal.downloadBook).not.toHaveBeenCalled();
    const release = f.gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();
  });
  it('does not interpret a missing post-migration row as download permission', async () => {
    const f = fixture(record);
    await expect(f.materializer.download(id)).rejects.toThrow('Migrated publication unavailable');
    expect(f.journal.downloadBook).not.toHaveBeenCalled();
  });
  it('excludes readers and overlapping selection until the guarded call settles', async () => {
    const f = fixture();
    const release = f.gate.tryAcquire(id)!;
    expect(await f.materializer.download(id)).toEqual({status:'deferred',reason:'book-busy'});
    expect(f.sqlite.list).not.toHaveBeenCalled();
    release();
    let finish!: (value:BookProjection | null) => void;
    f.journal.downloadBook.mockImplementationOnce(() => new Promise(resolve => {finish=resolve;}));
    const pending = f.materializer.download(id);
    await vi.waitFor(() => expect(f.journal.downloadBook).toHaveBeenCalled());
    expect(f.gate.tryAcquire(id)).toBeNull();
    expect(await f.materializer.download(id)).toEqual({status:'deferred',reason:'book-busy'});
    finish(null);
    expect(await pending).toEqual({status:'deferred',reason:'storage-contention'});
    const next = f.gate.tryAcquire(id);
    expect(next).not.toBeNull();
    next?.();
  });
  it('preserves a deferred conflict result without issuing a remote read', async () => {
    const f = fixture();
    const projection: BookProjection = {kind:'deferred',reason:'conflict'};
    f.journal.downloadBook.mockResolvedValueOnce(projection);
    expect(await f.materializer.download(id)).toEqual({status:'projected',projection});
    expect(f.read).not.toHaveBeenCalled();
  });
  it('releases its lease when the guarded download rejects', async () => {
    const f = fixture();
    f.journal.downloadBook.mockRejectedValueOnce(new Error('offline'));
    await expect(f.materializer.download(id)).rejects.toThrow('offline');
    const release = f.gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();
  });
  it('rejects invalid identity before any storage access', async () => {
    const f = fixture();
    await expect(f.materializer.download('invalid')).rejects.toThrow('Invalid publication identity');
    expect(f.sqlite.list).not.toHaveBeenCalled();
  });
});
