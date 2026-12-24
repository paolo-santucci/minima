/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { strings } from '../strings';
import {
  catalogEntryEligibility,
  type CatalogAvailabilityEntry,
} from './catalog-availability';
import { presentCatalogEntry } from './catalog-presentation';

const metadata = {id:'book',title:'Title',author:'Author',filename:'book.epub'};
const HEAD = '11111111-1111-4111-8111-111111111111';
const OTHER_HEAD = '22222222-2222-4222-8222-222222222222';

interface FactsInput {
  status?: CatalogAvailabilityEntry['status'];
  local?: CatalogAvailabilityEntry['local'];
  content?: CatalogAvailabilityEntry['content'];
  observedOperation?: string | null;
  removed?: boolean;
  pendingCapture?: boolean;
  localMetadata?: CatalogAvailabilityEntry['localMetadata'];
  versions?: CatalogAvailabilityEntry['versions'];
  recoverability?: CatalogAvailabilityEntry['recoverability'];
}

function makeEntry(overrides: FactsInput = {}): CatalogAvailabilityEntry {
  const facts = {
    bookId:'book',
    status:overrides.status ?? 'live',
    observedOperation:overrides.observedOperation ?? null,
    local:overrides.local ?? 'absent',
    content:overrides.content ?? {kind:'absent' as const,generation:null},
    removed:overrides.removed ?? false,
    pendingCapture:overrides.pendingCapture ?? false,
    localMetadata:overrides.localMetadata === undefined ? null : overrides.localMetadata,
    versions:overrides.versions ?? [{operationId:HEAD,metadata}],
    recoverability:overrides.recoverability ?? {kind:'missing' as const},
  };
  const eligibility = catalogEntryEligibility(facts);
  return {...facts,...eligibility,canRequestDownload:eligibility.transfer.kind !== 'none'};
}

describe('remote catalog presentation', () => {
  it('separates causal status from independent content availability', () => {
    expect(presentCatalogEntry(makeEntry())).toEqual({
      status:'Synchronized',
      availability:'Not downloaded',
      versions:[{operationId:HEAD,metadata}],
      canOpen:false,
      reason:null,
      removed:false,
    });
  });

  it('distinguishes present, absent and unknown availability', () => {
    const present = makeEntry({
      local:'native',localMetadata:metadata,content:{kind:'present',generation:1,byteLength:10},
    });
    expect(presentCatalogEntry(present)).toMatchObject({
      availability:'On this device',canOpen:true,
      reason:'This book is already on this device.',
    });
    expect(presentCatalogEntry(makeEntry({
      local:'native',localMetadata:metadata,observedOperation:'old',
      content:{kind:'absent',generation:2},
    }))).toMatchObject({
      availability:'Not downloaded',canOpen:false,
      reason:null,
    });
    expect(presentCatalogEntry(makeEntry({
      local:'absent',localMetadata:null,content:{kind:'absent',generation:null},
    })).availability).toBe('Not downloaded');
    expect(presentCatalogEntry(makeEntry({
      content:{kind:'unknown'},
    })).availability).toBe('Availability unknown');
  });

  it('keeps conflict causal status and tombstones independently labelled', () => {
    const versions = [
      {operationId:HEAD,metadata},
      {operationId:'22222222-2222-4222-8222-222222222222',metadata:null},
    ];
    const conflict = presentCatalogEntry(makeEntry({
      status:'conflict',local:'native',localMetadata:metadata,
      content:{kind:'present',generation:1,byteLength:10},versions,
    }));
    expect(conflict).toMatchObject({
      status:'Two versions: choose one',availability:'On this device',canOpen:true,
      reason:'This book has two versions. Choose one.',
    });
    expect(conflict.versions).toEqual(versions);

    const tombstone = presentCatalogEntry(makeEntry({
      status:'tombstone',local:'native',localMetadata:metadata,
      content:{kind:'present',generation:1,byteLength:10},versions:[{operationId:'delete',metadata:null}],
    }));
    expect(tombstone).toMatchObject({
      status:'Removed on another device',availability:'On this device',canOpen:false,
      reason:strings.reasonRemoved,
    });
  });

  it('labels a governed removal without offering any open control', () => {
    const removed = presentCatalogEntry(makeEntry({
      local:'native',localMetadata:metadata,removed:true,
      content:{kind:'present',generation:2,byteLength:10},
    }));
    expect(removed).toMatchObject({
      status:'Removed from the library on all devices',availability:'On this device',
      canOpen:false,reason:strings.reasonRemoved,
      removed:true,
    });
  });

  it('gives fixed pending-capture copy', () => {
    expect(presentCatalogEntry(makeEntry({pendingCapture:true}))).toMatchObject({
      status:'Changes waiting to synchronize',availability:'Not downloaded',
      canOpen:false,
      reason:'Some changes are not synchronized yet. Synchronize, then try again.',
    });
  });

  it('presents a restored retained row as present and available', () => {
    const entry = makeEntry({
      local:'native',localMetadata:metadata,observedOperation:HEAD,
      content:{kind:'present',generation:2,byteLength:10},removed:false,
      versions:[{operationId:HEAD,metadata}],
    });
    expect(presentCatalogEntry(entry)).toEqual({
      status:'Synchronized',
      availability:'On this device',
      versions:[{operationId:HEAD,metadata}],
      canOpen:true,
      reason:'This book is already on this device.',
      removed:false,
    });
  });

  it('presents restored absent-content identities as downloadable cloud cards', () => {
    const retained = makeEntry({
      local:'native',localMetadata:metadata,observedOperation:HEAD,
      content:{kind:'absent',generation:2},removed:false,
      versions:[{operationId:HEAD,metadata}],
    });
    expect(presentCatalogEntry(retained)).toMatchObject({
      status:'Synchronized',availability:'Not downloaded',canOpen:false,reason:null,removed:false,
    });
    expect(retained.transfer).toEqual({kind:'redownload',bookHeadId:HEAD});

    const cloud = makeEntry({
      local:'absent',localMetadata:null,observedOperation:OTHER_HEAD,
      content:{kind:'absent',generation:null},removed:false,
      versions:[{operationId:HEAD,metadata}],
    });
    expect(cloud.transfer).toEqual({kind:'download',bookHeadId:HEAD});
    expect(cloud.canRequestDownload).toBe(true);
    expect(presentCatalogEntry(cloud)).toEqual({
      status:'Synchronized',
      availability:'Not downloaded',
      versions:[{operationId:HEAD,metadata}],
      canOpen:false,
      reason:null,
      removed:false,
    });
  });

  it('never exposes notes, anchors, quotes or bytes in tombstone summaries', () => {
    const poisoned = {
      ...metadata,
      note:'NOTE_SENTINEL',
      anchor:'ANCHOR_SENTINEL',
      quote:'QUOTE_SENTINEL',
      bytes:'BYTES_SENTINEL',
    } as unknown as typeof metadata;
    const entry = makeEntry({
      status:'tombstone',local:'native',localMetadata:metadata,removed:true,
      content:{kind:'present',generation:1,byteLength:10},
      versions:[{operationId:'delete',metadata:null},{operationId:HEAD,metadata:poisoned}],
    });
    const result = presentCatalogEntry(entry);
    const serialized = JSON.stringify(result);
    for (const sentinel of ['NOTE_SENTINEL','ANCHOR_SENTINEL','QUOTE_SENTINEL','BYTES_SENTINEL']) {
      expect(serialized).not.toContain(sentinel);
    }
    expect(result.canOpen).toBe(false);
    expect(result.versions[1]?.metadata).toEqual(metadata);
  });

  it('has no runtime platform, provider, SQLite or Svelte imports', () => {
    const source = readFileSync(new URL('./catalog-presentation.ts', import.meta.url), 'utf8');
    const withoutTypeImports = source.replace(/import\s+type\b[\s\S]*?from\s+['"][^'"]+['"];?/g, '');
    const imports = [...withoutTypeImports.matchAll(/import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g)]
      .map(match => match[1])
      .filter((specifier): specifier is string => specifier !== undefined);
    for (const specifier of imports) {
      expect(specifier).not.toMatch(/^(?:svelte|@tauri-apps|@zip\.js|fflate|sqlite|node:|\.\.\/storage|\.\/native-|.*provider)/);
    }
  });
});
