/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { BookMetadata } from '../model';
import type { CatalogItem, CatalogReply } from './materialization-contract';
import type { RemoteCatalogEntry } from './remote-catalog';
import {
  catalogEntryEligibility,
  catalogReasonMessage,
  listCatalogAvailability,
  selectCatalogConflict,
  selectCatalogDownload,
  selectCatalogTransfer,
  type CatalogAvailabilityEntry,
} from './catalog-availability';

const book = (id: string): BookMetadata => ({id,title:'Book',author:'Author',filename:'book.epub'});
const HEAD = '11111111-1111-4111-8111-111111111111';
const OTHER_HEAD = '22222222-2222-4222-8222-222222222222';
const EVIDENCE = '33333333-3333-4333-8333-333333333333';

const entry = (
  id: string,
  status: RemoteCatalogEntry['status'] = 'live',
  observedOperation: string | null = null,
): RemoteCatalogEntry => ({
  bookId:id,status,observedOperation,versions:status === 'conflict'
    ? [{operationId:HEAD,metadata:book(id)},{operationId:OTHER_HEAD,metadata:null}]
    : [{operationId:HEAD,metadata:status === 'tombstone' ? null : book(id)}],
});

interface FactsInput {
  status?: RemoteCatalogEntry['status'];
  observedOperation?: string | null;
  local?: CatalogAvailabilityEntry['local'];
  content?: CatalogAvailabilityEntry['content'];
  removed?: boolean;
  pendingCapture?: boolean;
  localMetadata?: BookMetadata | null;
  versions?: RemoteCatalogEntry['versions'];
  recoverability?: CatalogAvailabilityEntry['recoverability'];
  bookId?: string;
}

function facts(overrides: FactsInput = {}) {
  const id = overrides.bookId ?? 'book';
  return {
    bookId:id,
    status:overrides.status ?? 'live',
    versions:overrides.versions ?? [{operationId:HEAD,metadata:book(id)}],
    observedOperation:overrides.observedOperation === undefined ? null : overrides.observedOperation,
    local:overrides.local ?? 'native',
    content:overrides.content ?? {kind:'present' as const,generation:1,byteLength:10},
    removed:overrides.removed ?? false,
    recoverability:overrides.recoverability ?? {kind:'missing' as const},
    localMetadata:overrides.localMetadata === undefined ? book(id) : overrides.localMetadata,
    pendingCapture:overrides.pendingCapture ?? false,
  };
}

function makeEntry(overrides: FactsInput = {}): CatalogAvailabilityEntry {
  const base = facts(overrides);
  const eligibility = catalogEntryEligibility(base);
  return {
    ...base,
    ...eligibility,
    canRequestDownload:eligibility.transfer.kind !== 'none',
  };
}

describe('catalog availability eligibility matrix', () => {
  it('opens only present nonremoved verified live or conflicted content', () => {
    for (const status of ['live','conflict'] as const) {
      const eligibility = catalogEntryEligibility(facts({status,content:{kind:'present',generation:1,byteLength:10}}));
      expect(eligibility.canOpen).toBe(true);
    }
    for (const overrides of [
      {content:{kind:'absent' as const,generation:1}},
      {removed:true},
      {status:'tombstone' as const},
      {content:{kind:'legacy-candidate' as const}},
      {local:'legacy-candidate' as const,content:{kind:'present' as const,generation:1,byteLength:10}},
      {content:{kind:'unknown' as const}},
    ]) {
      expect(catalogEntryEligibility(facts(overrides)).canOpen).toBe(false);
    }
  });

  it('offers download only for eligible unobserved absent live content', () => {
    const remoteOnly = catalogEntryEligibility(facts({
      local:'absent',localMetadata:null,content:{kind:'absent',generation:null},
    }));
    expect(remoteOnly).toEqual({
      canOpen:false,
      transfer:{kind:'download',bookHeadId:HEAD},
    });
    expect(catalogEntryEligibility(facts({
      local:'native',content:{kind:'absent',generation:2},
    }))).toEqual({canOpen:false,transfer:{kind:'download',bookHeadId:HEAD}});
  });

  it('offers redownload only for observed absent content with intact metadata', () => {
    const observed = catalogEntryEligibility(facts({
      local:'native',observedOperation:OTHER_HEAD,content:{kind:'absent',generation:2},
    }));
    expect(observed).toEqual({canOpen:false,transfer:{kind:'redownload',bookHeadId:HEAD}});
    const missingMetadata = catalogEntryEligibility(facts({
      local:'absent',localMetadata:null,observedOperation:OTHER_HEAD,
      content:{kind:'absent',generation:null},
    }));
    expect(missingMetadata).toMatchObject({canOpen:false,transfer:{kind:'none',reason:'invalid-selection'}});
    const divergentMetadata = catalogEntryEligibility(facts({
      local:'native',localMetadata:{...book('book'),title:'Local'},
      observedOperation:OTHER_HEAD,content:{kind:'absent',generation:2},
    }));
    expect(divergentMetadata).toMatchObject({canOpen:false,transfer:{kind:'none',reason:'local-divergence'}});
  });

  it('suppresses transfers with fixed reasons for hidden, removed, conflicted and pending states', () => {
    const cases: Array<[FactsInput, string]> = [
      [{pendingCapture:true}, 'pending-capture'],
      [{removed:true}, 'removed'],
      [{status:'tombstone'}, 'removed'],
      [{status:'conflict'}, 'book-conflict'],
      [{content:{kind:'present',generation:1,byteLength:10}}, 'already-present'],
      [{local:'legacy-candidate',localMetadata:null,content:{kind:'legacy-candidate'}}, 'unavailable'],
      [{content:{kind:'unknown'}}, 'unavailable'],
    ];
    for (const [overrides, reason] of cases) {
      const result = catalogEntryEligibility(facts(overrides));
      expect(result.transfer).toMatchObject({kind:'none',reason});
      if (result.transfer.kind === 'none') {
        expect(result.transfer.message).toBe(catalogReasonMessage(reason as never));
      }
    }
  });

  it('never opens or downloads a legacy candidate even when observed and live', () => {
    const legacy = makeEntry({
      local:'legacy-candidate',localMetadata:null,content:{kind:'legacy-candidate'},
      observedOperation:OTHER_HEAD,
    });
    expect(legacy.canOpen).toBe(false);
    expect(legacy.transfer).toMatchObject({kind:'none',reason:'unavailable'});
    expect(legacy.canRequestDownload).toBe(false);
  });

  it('uses the general invalid-selection copy for non-annotation actions', () => {
    expect(catalogReasonMessage('invalid-selection')).toBe('This selection is invalid. Review again.');
  });
});

describe('remote catalog availability listing', () => {
  it('combines journal causes with separate content availability and recoverability', async () => {
    const ids = ['native','legacy','remote','evicted','conflict','deleted','removed'];
    const entries = [
      entry('native'),entry('legacy'),entry('remote'),
      entry('evicted','live','old'),entry('conflict','conflict'),
      entry('deleted','tombstone'),entry('removed'),
    ];
    const items: CatalogItem[] = [
      {
        metadata:book('native'),content:{kind:'present',generation:1,byteLength:10},removed:false,
        recoverability:{kind:'verified',evidenceId:EVIDENCE},
      },
      {
        metadata:book('evicted'),content:{kind:'absent',generation:2},removed:false,
        recoverability:{kind:'missing'},
      },
      {
        metadata:book('removed'),content:{kind:'present',generation:3,byteLength:10},removed:true,
        recoverability:{kind:'stale'},
      },
    ];
    const read = vi.fn(async () => new ArrayBuffer(1));
    const provider = vi.fn(async () => new Uint8Array());
    const reply: CatalogReply = {revision:7,pendingCapture:false,items};
    const journal = {listRemoteCatalog:vi.fn(async () => ({revision:7,entries}))};
    const native = {listCatalog:vi.fn(async () => reply),list:vi.fn(async () => []),read,provider};
    const legacy = {ids:vi.fn(async () => ['native','legacy'])};
    const result = await listCatalogAvailability(journal,native,legacy);
    expect(result?.revision).toBe(7);
    const byId = new Map(result?.entries.map(value => [value.bookId,value]));
    expect(byId.get('native')).toMatchObject({
      local:'native',content:{kind:'present',generation:1,byteLength:10},removed:false,
      recoverability:{kind:'verified',evidenceId:EVIDENCE},canOpen:true,
      transfer:{kind:'none',reason:'already-present'},canRequestDownload:false,
    });
    expect(byId.get('legacy')).toMatchObject({
      local:'legacy-candidate',content:{kind:'legacy-candidate'},canOpen:false,
      transfer:{kind:'none',reason:'unavailable'},canRequestDownload:false,
    });
    expect(byId.get('remote')).toMatchObject({
      local:'absent',content:{kind:'absent',generation:null},canOpen:false,
      transfer:{kind:'download',bookHeadId:HEAD},canRequestDownload:true,
    });
    expect(byId.get('evicted')).toMatchObject({
      local:'native',content:{kind:'absent',generation:2},observedOperation:'old',canOpen:false,
      transfer:{kind:'redownload',bookHeadId:HEAD},canRequestDownload:true,
    });
    expect(byId.get('conflict')).toMatchObject({
      status:'conflict',transfer:{kind:'none',reason:'book-conflict'},canRequestDownload:false,
    });
    expect(byId.get('deleted')).toMatchObject({
      status:'tombstone',transfer:{kind:'none',reason:'removed'},canOpen:false,
    });
    expect(byId.get('removed')).toMatchObject({
      removed:true,recoverability:{kind:'stale'},canOpen:false,
      transfer:{kind:'none',reason:'removed'},canRequestDownload:false,
    });
    expect(ids).toHaveLength(entries.length);
    expect(native.list).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
    expect(entries[2]).not.toHaveProperty('local');
  });

  it('renders pending capture labels without granting any transfer', async () => {
    const entries = [entry('remote'),entry('native')];
    const reply: CatalogReply = {
      revision:4,pendingCapture:true,items:[{
        metadata:book('native'),content:{kind:'present',generation:1,byteLength:10},removed:false,
        recoverability:{kind:'missing'},
      }],
    };
    const result = await listCatalogAvailability(
      {listRemoteCatalog:async () => ({revision:4,entries,pendingCapture:true})},
      {listCatalog:async () => reply},
      {ids:async () => []},
    );
    expect(result?.entries.every(value => value.pendingCapture)).toBe(true);
    expect(result?.entries.every(value => value.transfer.kind === 'none' &&
      value.transfer.reason === 'pending-capture')).toBe(true);
  });

  it('treats metadata-only legacy native listings as unverified availability', async () => {
    const result = await listCatalogAvailability(
      {listRemoteCatalog:async () => ({revision:1,entries:[entry('native')]})},
      {list:vi.fn(async () => [book('native')])},
      {ids:vi.fn(async () => [])},
    );
    expect(result?.entries[0]).toMatchObject({
      local:'native',content:{kind:'unknown'},canOpen:false,
      transfer:{kind:'none',reason:'unavailable'},canRequestDownload:false,
    });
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
    await expect(listCatalogAvailability(journal,{listCatalog:async () => {throw new Error('native unavailable');}},
      {ids:async () => []})).rejects.toThrow('native unavailable');
    await expect(listCatalogAvailability(journal,{list:async () => {throw new Error('native unavailable');}},
      {ids:async () => []})).rejects.toThrow('native unavailable');
    await expect(listCatalogAvailability(journal,{list:async () => []},
      {ids:async () => {throw new Error('legacy unavailable');}})).rejects.toThrow('legacy unavailable');
  });

  it('retains conflicts even for locally present books without granting transfers', async () => {
    const conflict = entry('native','conflict');
    const result = await listCatalogAvailability({listRemoteCatalog:async () => ({revision:2,entries:[conflict]})},
      {listCatalog:async () => ({revision:2,pendingCapture:false,items:[{
        metadata:book('native'),content:{kind:'present',generation:1,byteLength:10},removed:false,
        recoverability:{kind:'missing'},
      }]})},{ids:async () => []});
    expect(result?.entries[0]).toMatchObject({
      ...conflict,local:'native',canOpen:true,
      transfer:{kind:'none',reason:'book-conflict'},canRequestDownload:false,
    });
  });
});

describe('explicit catalog transfer selection', () => {
  it('binds download and redownload selections to revision and displayed head', () => {
    const entries = [
      makeEntry({bookId:'remote',local:'absent',localMetadata:null,content:{kind:'absent',generation:null}}),
      makeEntry({bookId:'evicted',observedOperation:OTHER_HEAD,content:{kind:'absent',generation:2}}),
      makeEntry({bookId:'present'}),
      makeEntry({bookId:'conflict',status:'conflict',observedOperation:OTHER_HEAD}),
      makeEntry({bookId:'deleted',status:'tombstone',content:{kind:'absent',generation:null}}),
      makeEntry({bookId:'removed',removed:true,content:{kind:'absent',generation:2}}),
      makeEntry({bookId:'legacy',local:'legacy-candidate',localMetadata:null,
        content:{kind:'legacy-candidate'}}),
      makeEntry({bookId:'pending',pendingCapture:true,local:'absent',localMetadata:null,
        content:{kind:'absent',generation:null}}),
    ];
    const catalog = {revision:7,entries};
    expect(selectCatalogDownload(catalog,'remote')).toEqual({bookId:'remote',revision:7,operationId:HEAD});
    expect(selectCatalogTransfer(catalog,'remote')).toEqual({
      bookId:'remote',revision:7,operationId:HEAD,kind:'download',
    });
    expect(selectCatalogDownload(catalog,'evicted')).toEqual({bookId:'evicted',revision:7,operationId:HEAD});
    expect(selectCatalogTransfer(catalog,'evicted')).toEqual({
      bookId:'evicted',revision:7,operationId:HEAD,kind:'redownload',
    });
    for (const id of ['present','conflict','deleted','removed','legacy','pending','missing']) {
      expect(selectCatalogDownload(catalog,id)).toBeNull();
      expect(selectCatalogTransfer(catalog,id)).toBeNull();
    }
  });
});

describe('explicit live conflict selection', () => {
  const local = makeEntry({
    bookId:'native',status:'conflict',observedOperation:'old',
    versions:[{operationId:HEAD,metadata:book('native')},{operationId:OTHER_HEAD,metadata:null}],
  });
  const catalog = {revision:12,entries:[local]};
  it('binds a chosen live version to every displayed head and revision', () => {
    expect(selectCatalogConflict(catalog,'native',HEAD)).toEqual({
      bookId:'native',revision:12,headIds:[HEAD,OTHER_HEAD],selectedId:HEAD,
    });
  });
  it('does not offer deletion, unknown versions or missing observations', () => {
    expect(selectCatalogConflict(catalog,'native',OTHER_HEAD)).toBeNull();
    expect(selectCatalogConflict(catalog,'native','missing')).toBeNull();
    expect(selectCatalogConflict(catalog,'missing',HEAD)).toBeNull();
    expect(selectCatalogConflict({...catalog,entries:[makeEntry({
      bookId:'native',status:'conflict',observedOperation:null,
      versions:[{operationId:HEAD,metadata:book('native')},{operationId:OTHER_HEAD,metadata:null}],
    })]},'native',HEAD)).toBeNull();
  });
  it('does not offer pending, removed, legacy-only or non-conflicting entries', () => {
    for (const overrides of [
      {bookId:'native',status:'conflict' as const,observedOperation:'old',pendingCapture:true},
      {bookId:'native',status:'conflict' as const,observedOperation:'old',removed:true},
      {bookId:'native',status:'conflict' as const,observedOperation:'old',
        local:'legacy-candidate' as const,localMetadata:null,content:{kind:'legacy-candidate' as const}},
      {bookId:'native',status:'live' as const,observedOperation:'old'},
    ]) {
      expect(selectCatalogConflict({...catalog,entries:[makeEntry({
        ...overrides,
        versions:[{operationId:HEAD,metadata:book('native')},{operationId:OTHER_HEAD,metadata:null}],
      })]},'native',HEAD)).toBeNull();
    }
  });
});

describe('explicit remote-only conflict selection', () => {
  const remote = makeEntry({
    bookId:'remote',status:'conflict',local:'absent',localMetadata:null,
    content:{kind:'absent',generation:null},
    versions:[{operationId:HEAD,metadata:book('remote')},{operationId:OTHER_HEAD,metadata:null}],
  });
  const catalog = {revision:12,entries:[remote]};
  it('binds an unobserved remote-only live selection to all heads', () => {
    expect(selectCatalogConflict(catalog,'remote',HEAD)).toEqual({
      bookId:'remote',revision:12,headIds:[HEAD,OTHER_HEAD],selectedId:HEAD,
    });
  });
  it('refuses deletion, prior observations, possible legacy copies and unobserved native rows', () => {
    expect(selectCatalogConflict(catalog,'remote',OTHER_HEAD)).toBeNull();
    for (const candidate of [makeEntry({
      ...remote,observedOperation:'old',
    }),makeEntry({
      ...remote,local:'legacy-candidate',content:{kind:'legacy-candidate'},
    }),makeEntry({
      ...remote,local:'native',localMetadata:book('remote'),content:{kind:'present',generation:1,byteLength:10},
    })]) {
      expect(selectCatalogConflict({...catalog,entries:[candidate]},'remote',HEAD)).toBeNull();
    }
  });
});

describe('catalog availability purity', () => {
  it('has no runtime platform, provider, SQLite or Svelte imports', () => {
    const source = readFileSync(new URL('./catalog-availability.ts', import.meta.url), 'utf8');
    const imports = runtimeImports(source);
    expect(imports.length).toBeGreaterThan(0);
    for (const specifier of imports) {
      expect(specifier).not.toMatch(/^(?:svelte|@tauri-apps|@zip\.js|fflate|sqlite|node:|\.\.\/storage|\.\/native-|.*provider)/);
    }
  });
});

function runtimeImports(source: string): string[] {
  const withoutTypeImports = source.replace(/import\s+type\b[\s\S]*?from\s+['"][^'"]+['"];?/g, '');
  const result: string[] = [];
  for (const match of withoutTypeImports.matchAll(/import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g)) {
    const specifier = match[1];
    if (specifier) result.push(specifier);
  }
  return result;
}
