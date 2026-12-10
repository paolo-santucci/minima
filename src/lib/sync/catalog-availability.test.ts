/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import type { BookMetadata } from '../model';
import type { RemoteCatalogEntry } from './remote-catalog';
import { listCatalogAvailability, selectCatalogDownload } from './catalog-availability';

const book = (id: string): BookMetadata => ({id,title:'Book',author:'Author',filename:'book.epub'});
const entry = (id: string, status: RemoteCatalogEntry['status'] = 'live',
  observedOperation: string | null = null): RemoteCatalogEntry => ({
  bookId:id,status,observedOperation,versions:status === 'conflict'
    ? [{operationId:'live',metadata:book(id)},{operationId:'delete',metadata:null}]
    : [{operationId:'head',metadata:status === 'tombstone' ? null : book(id)}],
});

describe('remote catalog availability', () => {
  it('only offers unobserved, live, locally absent entries for explicit selection', async () => {
    const entries = [entry('native'),entry('legacy'),entry('remote'),
      entry('evicted','live','old'),entry('conflict','conflict'),entry('deleted','tombstone')];
    const journal = {listRemoteCatalog:vi.fn(async () => ({revision:7,entries}))};
    const native = {list:vi.fn(async () => [book('native')])};
    const legacy = {ids:vi.fn(async () => ['native','legacy'])};
    const result = await listCatalogAvailability(journal,native,legacy);
    expect(result).toEqual({revision:7,entries:entries.map((value,index) => ({
      ...value,local:index === 0 ? 'native' : index === 1 ? 'legacy-candidate' : 'absent',
      canRequestDownload:index === 2,
    }))});
    expect(native.list).toHaveBeenCalledTimes(1);
    expect(legacy.ids).toHaveBeenCalledTimes(1);
    expect(entries[2]).not.toHaveProperty('local');
  });

  it('defers without consulting local storage when capture is pending', async () => {
    const native = {list:vi.fn(async () => [])};
    const legacy = {ids:vi.fn(async () => [])};
    expect(await listCatalogAvailability({listRemoteCatalog:async () => null},native,legacy)).toBeNull();
    expect(native.list).not.toHaveBeenCalled();
    expect(legacy.ids).not.toHaveBeenCalled();
  });

  it('propagates unavailable local storage instead of offering unsafe downloads', async () => {
    const journal = {listRemoteCatalog:async () => ({revision:1,entries:[entry('remote')]})};
    await expect(listCatalogAvailability(journal,{list:async () => {throw new Error('native unavailable');}},
      {ids:async () => []})).rejects.toThrow('native unavailable');
    await expect(listCatalogAvailability(journal,{list:async () => []},
      {ids:async () => {throw new Error('legacy unavailable');}})).rejects.toThrow('legacy unavailable');
  });

  it('retains conflicts even for locally present books', async () => {
    const conflict = entry('native','conflict');
    const result = await listCatalogAvailability({listRemoteCatalog:async () => ({revision:2,entries:[conflict]})},
      {list:async () => [book('native')]},{ids:async () => []});
    expect(result?.entries).toEqual([{...conflict,local:'native',canRequestDownload:false}]);
  });
});

describe('explicit catalog selection', () => {
  it('creates a revision and head bound request only for a selectable live book', () => {
    const entries = [
      {...entry('remote'),local:'absent' as const,canRequestDownload:true},
      {...entry('conflict','conflict'),local:'absent' as const,canRequestDownload:false},
      {...entry('deleted','tombstone'),local:'absent' as const,canRequestDownload:false},
      {...entry('local'),local:'native' as const,canRequestDownload:false},
    ];
    const catalog = {revision:7,entries};
    expect(selectCatalogDownload(catalog,'remote')).toEqual({bookId:'remote',revision:7,operationId:'head'});
    for (const id of ['conflict','deleted','local','missing']) {
      expect(selectCatalogDownload(catalog,id)).toBeNull();
    }
  });
});
