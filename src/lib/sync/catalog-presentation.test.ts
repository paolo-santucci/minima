/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import type { CatalogAvailabilityEntry } from './catalog-availability';
import { presentCatalogEntry } from './catalog-presentation';

const metadata = {id:'book',title:'Title',author:'Author',filename:'book.epub'};
const live: CatalogAvailabilityEntry = {
  bookId:'book',status:'live',local:'absent',observedOperation:null,canRequestDownload:true,
  versions:[{operationId:'live',metadata}],
};

describe('remote catalog presentation', () => {
  it('distinguishes an eligible remote book from a previously observed absence', () => {
    expect(presentCatalogEntry(live)).toEqual({status:'Available remotely',availability:'Not downloaded',versions:live.versions});
    expect(presentCatalogEntry({...live,observedOperation:'old',canRequestDownload:false}).status)
      .toBe('Previously observed; download requires review');
  });

  it('distinguishes native storage from an unverified legacy copy', () => {
    expect(presentCatalogEntry({...live,local:'native',canRequestDownload:false}).availability).toBe('On this device');
    expect(presentCatalogEntry({...live,local:'legacy-candidate',canRequestDownload:false}).availability).toBe('Possible legacy copy');
  });

  it('preserves all competing versions, including deletions, even with a local copy', () => {
    const versions = [...live.versions,{operationId:'delete',metadata:null}];
    const result = presentCatalogEntry({...live,status:'conflict',local:'native',canRequestDownload:false,versions});
    expect(result).toEqual({status:'Conflict; review required',availability:'On this device',versions});
  });

  it('never presents a tombstone as permission to delete a local copy', () => {
    const versions = [{operationId:'delete',metadata:null}];
    expect(presentCatalogEntry({...live,status:'tombstone',local:'native',canRequestDownload:false,versions}))
      .toEqual({status:'Remote deletion recorded',availability:'On this device',versions});
  });
});
