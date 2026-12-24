/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { BookMetadata } from '../model';
import { strings } from '../strings';
import type { Expected } from './materialization-contract';
import {
  catalogEntryEligibility,
  type CatalogAvailabilityEntry,
} from './catalog-availability';
import {
  classifyEvictionEvidence,
  displayTitle,
  planLifecycleConfirmation,
  type ContentOrigin,
  type LifecycleInput,
} from './content-lifecycle';

const BOOK_ID = 'a'.repeat(64);
const HEAD = '11111111-1111-4111-8111-111111111111';
const HEAD_2 = '22222222-2222-4222-8222-222222222222';
const EVIDENCE = '33333333-3333-4333-8333-333333333333';
const metadata: BookMetadata = {id:BOOK_ID,title:'Book',author:'Author',filename:'book.epub'};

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
    bookId:BOOK_ID,
    status:overrides.status ?? 'live',
    observedOperation:overrides.observedOperation === undefined ? HEAD : overrides.observedOperation,
    local:overrides.local ?? 'native',
    content:overrides.content ?? {kind:'present' as const,generation:1,byteLength:10},
    removed:overrides.removed ?? false,
    pendingCapture:overrides.pendingCapture ?? false,
    localMetadata:overrides.localMetadata === undefined ? metadata : overrides.localMetadata,
    versions:overrides.versions ?? [{operationId:HEAD,metadata}],
    recoverability:overrides.recoverability ?? {kind:'verified' as const,evidenceId:EVIDENCE},
  };
  const eligibility = catalogEntryEligibility(facts);
  return {...facts,...eligibility,canRequestDownload:eligibility.transfer.kind !== 'none'};
}

function cloudEntry(overrides: FactsInput = {}): CatalogAvailabilityEntry {
  return makeEntry({
    status:'live',
    local:'absent',
    localMetadata:null,
    observedOperation:null,
    content:{kind:'absent',generation:null},
    versions:[{operationId:HEAD,metadata}],
    recoverability:{kind:'missing'},
    ...overrides,
  });
}

function expectedFor(entry: CatalogAvailabilityEntry): Expected {
  let content: Expected['content'];
  if (entry.content.kind === 'present') {
    content = {
      kind:'present',generation:entry.content.generation,byteLength:entry.content.byteLength,
    };
  } else if (entry.content.kind === 'absent' && entry.content.generation !== null) {
    content = {kind:'absent',generation:entry.content.generation};
  } else {
    content = null;
  }
  return {
    metadata:entry.local === 'native' ? entry.localMetadata : null,
    state:null,
    content,
    removed:entry.removed,
  };
}

type InputOptions = {
  origin?: ContentOrigin;
  expected?: Partial<Expected>;
  readerBusy?: boolean;
  contention?: boolean;
};

function inputFor(
  entry: CatalogAvailabilityEntry,
  options: InputOptions = {},
): LifecycleInput {
  const expected = {...expectedFor(entry),...options.expected};
  const input: LifecycleInput = {
    entry,revision:7,expected,
    ...(options.origin === undefined ? {} : {origin:options.origin}),
    ...(options.readerBusy ? {readerBusy:true} : {}),
    ...(options.contention ? {contention:true} : {}),
  };
  return input;
}

function uuid(index: number): string {
  return `44444444-4444-4444-8444-${index.toString(16).padStart(12,'0')}`;
}

describe('content lifecycle confirmation plans', () => {
  it('produces distinct catalog-backed download and redownload confirmations bound to the live head', () => {
    const remoteOnly = cloudEntry();
    const download = planLifecycleConfirmation('download',inputFor(remoteOnly));
    expect(download).toMatchObject({
      kind:'confirm',
      plan:{
        action:'download',bookId:BOOK_ID,revision:7,
        title:strings.lifecycleDownloadTitle,
        consequence:strings.lifecycleDownloadBody,
        confirmLabel:strings.lifecycleDownloadConfirm,
        cancelLabel:strings.cancel,
        siblingControl:{
          placement:'outside-row-open-control',siblingOfOpen:true,mutuallyExclusiveWith:null,
        },
        exactHeads:[HEAD],
        request:{
          command:'install_sync_content',bookId:BOOK_ID,revision:7,
          expected:expectedFor(remoteOnly),bookHeadId:HEAD,
        },
      },
    });

    const evicted = makeEntry({
      observedOperation:'old',content:{kind:'absent',generation:2},
    });
    const redownload = planLifecycleConfirmation('redownload',inputFor(evicted));
    expect(redownload).toMatchObject({
      kind:'confirm',
      plan:{
        action:'redownload',
        title:strings.lifecycleRedownloadTitle,
        consequence:strings.lifecycleRedownloadBody,
        confirmLabel:strings.lifecycleRedownloadConfirm,
        exactHeads:[HEAD],
        request:{
          command:'redownload_sync_content',bookId:BOOK_ID,revision:7,
          expected:expectedFor(evicted),bookHeadId:HEAD,
        },
      },
    });
    expect(strings.lifecycleDownloadBody).not.toBe(strings.lifecycleRedownloadBody);
  });

  it('produces guarded eviction and catalog-backed global-removal plans naming the book', () => {
    const present = makeEntry();
    const eviction = planLifecycleConfirmation('evict',inputFor(present,{origin:'import'}));
    expect(eviction).toMatchObject({
      kind:'confirm',
      plan:{
        action:'evict',
        title:strings.lifecycleEvictTitle,
        consequence:strings.lifecycleEvictBody,
        confirmLabel:strings.lifecycleEvictConfirm,
        cancelLabel:strings.cancel,
        siblingControl:{
          placement:'outside-row-open-control',siblingOfOpen:true,mutuallyExclusiveWith:'remove',
        },
        exactHeads:[HEAD],
        request:{
          command:'evict_sync_content',bookId:BOOK_ID,revision:7,
          expected:expectedFor(present),evidenceId:EVIDENCE,
        },
      },
    });
    expect(strings.lifecycleEvictBody).toContain('book file from this device');
    expect(strings.lifecycleEvictBody).toContain('sync folder is not deleted');
    expect(strings.lifecycleEvictTitle).not.toContain(['Confirm','eviction'].join(' '));
    expect(strings.lifecycleEvictConfirm).toBe('Remove downloaded copy');

    const removal = planLifecycleConfirmation('remove',inputFor(present,{origin:'import'}));
    expect(removal).toMatchObject({
      kind:'confirm',
      plan:{
        action:'remove',
        title:strings.removeTitle('Book'),
        consequence:strings.removeBody,
        confirmLabel:strings.removeConfirm,
        cancelLabel:strings.cancel,
        siblingControl:{
          placement:'outside-row-open-control',siblingOfOpen:true,mutuallyExclusiveWith:'evict',
        },
        exactHeads:[HEAD],
        request:{
          command:'remove_sync_publication',bookId:BOOK_ID,revision:7,
          expected:expectedFor(present),reviewedHeads:[HEAD],
        },
      },
    });
    expect(removal).toMatchObject({plan:{title:'Remove “Book” from the library on all devices?'}});
    expect(removal).toMatchObject({plan:{confirmLabel:'Remove'}});
    expect(removal).toMatchObject({plan:{consequence:
      'Your highlights and notes stay. You can restore it in Settings → Synchronization → Removed books.'}});
    expect(removal).toMatchObject({plan:{consequence:strings.removeBody}});
  });

  it('keeps removal success copy distinct and pointing to Restore', () => {
    expect(strings.removedSuccess).toBe(
      'Book removed. You can restore it in Settings → Synchronization → Removed books.',
    );
    expect(strings.removedSuccess).toContain('removed');
    expect(strings.removedSuccess).toContain('restore');
    expect(strings.removeConfirm).toBe('Remove');
    expect(strings.removeBody).toContain('Your highlights and notes stay');
  });

  it('binds native global removal to the exact complete conflict head set', () => {
    const conflict = makeEntry({
      status:'conflict',
      versions:[
        {operationId:HEAD,metadata},
        {operationId:HEAD_2,metadata:null},
      ],
    });
    const plan = planLifecycleConfirmation('remove',inputFor(conflict));
    expect(plan).toMatchObject({
      kind:'confirm',
      plan:{
        title:strings.removeTitle('Book'),
        exactHeads:[HEAD,HEAD_2],
        request:{command:'remove_sync_publication',reviewedHeads:[HEAD,HEAD_2]},
      },
    });
  });

  it('plans explicit verify-copy without downloading, deleting or synchronizing', () => {
    const present = makeEntry({recoverability:{kind:'missing'}});
    const plan = planLifecycleConfirmation('verify-copy',inputFor(present));
    expect(plan).toMatchObject({
      kind:'confirm',
      plan:{
        action:'verify-copy',
        title:strings.lifecycleVerifyTitle,
        consequence:strings.lifecycleVerifyBody,
        confirmLabel:strings.lifecycleVerifyConfirm,
        cancelLabel:strings.cancel,
        siblingControl:{
          placement:'outside-row-open-control',siblingOfOpen:true,mutuallyExclusiveWith:null,
        },
        exactHeads:[HEAD],
        request:{command:'verify_sync_recoverability',bookId:BOOK_ID,revision:7,bookHeadId:HEAD},
      },
    });
    expect(strings.lifecycleVerifyBody).toContain('Nothing is downloaded or deleted');
    expect(strings.lifecycleVerifyBody).toContain('library is not synchronized');
  });
});

describe('journal-only cloud removal and display titles', () => {
  it('plans removal for a journal-only live cloud identity with null native rows', () => {
    const cloud = cloudEntry();
    const decision = planLifecycleConfirmation('remove',inputFor(cloud));
    expect(decision).toMatchObject({
      kind:'confirm',
      plan:{
        action:'remove',
        bookId:BOOK_ID,
        revision:7,
        title:strings.removeTitle('Book'),
        consequence:strings.removeBody,
        confirmLabel:strings.removeConfirm,
        cancelLabel:strings.cancel,
        siblingControl:{
          placement:'outside-row-open-control',siblingOfOpen:true,mutuallyExclusiveWith:'evict',
        },
        exactHeads:[HEAD],
        request:{
          command:'remove_sync_publication',
          bookId:BOOK_ID,
          revision:7,
          expected:{metadata:null,state:null,content:null,removed:false},
          reviewedHeads:[HEAD],
        },
      },
    });
    expect(decision).toMatchObject({plan:{title:'Remove “Book” from the library on all devices?'}});
  });

  it('agrees with the native head boundary at 128 heads and refuses 129', () => {
    const accepted = cloudEntry({
      versions:Array.from({length:128},(_,index)=>({
        operationId:uuid(index + 1),metadata,
      })),
    });
    const acceptedHeads = accepted.versions.map(version => version.operationId);
    expect(planLifecycleConfirmation('remove',inputFor(accepted))).toMatchObject({
      kind:'confirm',
      plan:{exactHeads:acceptedHeads,request:{reviewedHeads:acceptedHeads}},
    });

    const tooMany = cloudEntry({
      versions:Array.from({length:129},(_,index)=>({
        operationId:uuid(index + 1),metadata,
      })),
    });
    expect(planLifecycleConfirmation('remove',inputFor(tooMany))).toMatchObject({
      kind:'refused',reason:'journal-limit',
    });
  });

  it('returns unchanged for an all-tombstone journal-only identity', () => {
    const tombstone = cloudEntry({
      status:'tombstone',
      versions:[{operationId:HEAD,metadata:null}],
    });
    expect(planLifecycleConfirmation('remove',inputFor(tombstone))).toEqual({kind:'unchanged'});
  });

  it('refuses cloud conflicts, duplicate/empty heads, pending, stale and moved expectations', () => {
    const conflict = cloudEntry({
      status:'conflict',
      versions:[
        {operationId:HEAD,metadata},
        {operationId:HEAD_2,metadata:{...metadata,title:'Other'}},
      ],
    });
    const duplicate = cloudEntry({
      status:'live',
      versions:[
        {operationId:HEAD,metadata},
        {operationId:HEAD,metadata},
      ],
    });
    const empty = cloudEntry({versions:[]});
    const cases: Array<[CatalogAvailabilityEntry, InputOptions, string, string]> = [
      [conflict,{},'refused','book-conflict'],
      [duplicate,{},'refused','invalid-selection'],
      [empty,{},'refused','invalid-selection'],
      [cloudEntry({pendingCapture:true}),{},'deferred','pending-capture'],
      [cloudEntry(),{expected:{metadata:metadata}},'deferred','local-divergence'],
      [cloudEntry(),{expected:{state:{id:BOOK_ID,cfi:null,highlights:[],wordsPerMinute:225}}},
        'deferred','local-divergence'],
      [cloudEntry(),{expected:{content:{kind:'absent',generation:2}}},
        'deferred','local-divergence'],
      [cloudEntry(),{expected:{removed:true}},'deferred','local-divergence'],
    ];
    for (const [entry,options,kind,reason] of cases) {
      const decision = planLifecycleConfirmation('remove',inputFor(entry,options));
      expect(decision).toMatchObject({kind,reason});
      expect(decision).not.toHaveProperty('plan');
    }
  });

  it('shows supplied removals with native, cloud and filename fallback titles', () => {
    const fallback = makeEntry({
      localMetadata:{...metadata,title:'',filename:'local-fallback.epub'},
    });
    const plan = planLifecycleConfirmation('remove',inputFor(fallback));
    expect(plan).toMatchObject({
      kind:'confirm',
      plan:{title:strings.removeTitle('local-fallback.epub')},
    });

    const cloudFallback = cloudEntry({
      localMetadata:null,
      versions:[{operationId:HEAD,metadata:{...metadata,title:'',filename:'cloud-fallback.epub'}}],
    });
    expect(planLifecycleConfirmation('remove',inputFor(cloudFallback))).toMatchObject({
      kind:'confirm',
      plan:{title:strings.removeTitle('cloud-fallback.epub')},
    });

    const injected = {
      ...cloudEntry({localMetadata:{...metadata,title:'',filename:'Named.epub'},local:'absent'}),
      note:'private annotation text',
      provider:'https://provider.example/secret',
    };
    const decision = planLifecycleConfirmation('remove',inputFor(injected));
    expect(decision).toMatchObject({
      kind:'confirm',
      plan:{
        title:strings.removeTitle('Named.epub'),
        consequence:strings.removeBody,
        confirmLabel:strings.removeConfirm,
      },
    });
    const serialized = JSON.stringify(decision);
    expect(serialized).not.toContain('private annotation text');
    expect(serialized).not.toContain('provider.example');
  });

  it('displayTitle prefers local metadata, then the sole non-null cloud version, then filename, and refuses ambiguous rows', () => {
    expect(displayTitle(makeEntry())).toBe('Book');
    expect(displayTitle(makeEntry({
      localMetadata:{...metadata,title:'',filename:'local.epub'},
    }))).toBe('local.epub');

    expect(displayTitle(cloudEntry({
      localMetadata:null,
      versions:[{operationId:HEAD,metadata:{...metadata,title:'Cloud title'}}],
    }))).toBe('Cloud title');
    expect(displayTitle(cloudEntry({
      localMetadata:null,
      versions:[{operationId:HEAD,metadata:{...metadata,title:'',filename:'cloud.epub'}}],
    }))).toBe('cloud.epub');
    expect(displayTitle(cloudEntry({
      localMetadata:null,
      versions:[
        {operationId:HEAD,metadata:null},
        {operationId:HEAD_2,metadata:{...metadata,title:'Sole live'}},
      ],
    }))).toBe('Sole live');

    const conflict = cloudEntry({
      status:'conflict',
      versions:[
        {operationId:HEAD,metadata:{...metadata,title:'First'}},
        {operationId:HEAD_2,metadata:{...metadata,title:'Second'}},
      ],
    });
    expect(displayTitle(conflict)).toBeNull();
    const deletionOnly = cloudEntry({
      status:'tombstone',
      versions:[{operationId:HEAD,metadata:null}],
    });
    expect(displayTitle(deletionOnly)).toBeNull();
    expect(displayTitle(cloudEntry({
      localMetadata:null,
      versions:[{operationId:HEAD,metadata:{...metadata,title:'',filename:''}}],
    }))).toBeNull();
  });
});

describe('recoverability evidence precedence', () => {
  it('grants eviction only for verified current evidence', () => {
    const verified = makeEntry({recoverability:{kind:'verified',evidenceId:EVIDENCE}});
    expect(classifyEvictionEvidence(verified,'import')).toEqual({
      kind:'verified',evidenceId:EVIDENCE,
    });
    expect(planLifecycleConfirmation('evict',inputFor(verified,{origin:'import'}))).toMatchObject({
      kind:'confirm',
      plan:{request:{evidenceId:EVIDENCE}},
    });
  });

  it('classifies stale before origin, then only-known-copy and not-recoverable', () => {
    const stale = makeEntry({recoverability:{kind:'stale'}});
    expect(classifyEvictionEvidence(stale,'import')).toMatchObject({
      kind:'refused',reason:'evidence-stale',
      message:'Remote-copy verification is out of date. Verify again.',
    });
    expect(planLifecycleConfirmation('evict',inputFor(stale,{origin:'import'}))).toEqual({
      kind:'refused',reason:'evidence-stale',
      message:'Remote-copy verification is out of date. Verify again.',
    });

    const missing = makeEntry({recoverability:{kind:'missing'}});
    expect(classifyEvictionEvidence(missing,'import')).toMatchObject({
      kind:'refused',reason:'only-known-copy',
      message:'This may be the only copy. Keep it on this device.',
    });
    expect(classifyEvictionEvidence(missing,'download')).toMatchObject({
      kind:'refused',reason:'not-recoverable',
      message:'No verified remote copy is recorded. Keep the local copy.',
    });
    expect(classifyEvictionEvidence(missing,undefined)).toMatchObject({
      kind:'refused',reason:'only-known-copy',
    });
    expect(planLifecycleConfirmation('evict',inputFor(missing,{origin:'import'}))).toEqual({
      kind:'refused',reason:'only-known-copy',
      message:'This may be the only copy. Keep it on this device.',
    });
    expect(planLifecycleConfirmation('evict',inputFor(missing,{origin:'download'}))).toEqual({
      kind:'refused',reason:'not-recoverable',
      message:'No verified remote copy is recorded. Keep the local copy.',
    });
  });
});

describe('lifecycle refusals and deferrals', () => {
  it('refuses or defers ineligible native states without producing a confirmation plan', () => {
    const present = makeEntry();
    const absent = makeEntry({content:{kind:'absent',generation:2}});
    const cases: Array<[
      Parameters<typeof planLifecycleConfirmation>[0],
      CatalogAvailabilityEntry,
      InputOptions,
      string,
      string,
    ]> = [
      ['evict',absent,{},'refused','content-absent'],
      ['redownload',present,{},'refused','already-present'],
      ['download',present,{},'refused','already-present'],
      ['evict',makeEntry({removed:true}),{},'refused','removed'],
      ['download',makeEntry({removed:true}),{},'refused','removed'],
      ['remove',makeEntry({status:'tombstone',versions:[{operationId:HEAD,metadata:null}]}),{},'refused','removed'],
      ['remove',makeEntry({versions:[]}),{},'refused','invalid-selection'],
      ['remove',makeEntry({versions:Array.from({length:129},(_,index)=>({
        operationId:uuid(index + 1),metadata,
      }))}),{},'refused','journal-limit'],
      ['evict',cloudEntry(),{origin:'import'},'refused','unavailable'],
      ['verify-copy',cloudEntry(),{},'refused','unavailable'],
      ['evict',makeEntry({status:'conflict',versions:[{operationId:HEAD,metadata},{operationId:HEAD_2,metadata:null}]}),{},'refused','book-conflict'],
      ['verify-copy',makeEntry({status:'conflict',versions:[{operationId:HEAD,metadata},{operationId:HEAD_2,metadata:null}]}),{},'refused','book-conflict'],
      ['download',makeEntry({pendingCapture:true,local:'absent',localMetadata:null,content:{kind:'absent',generation:null}}),{},'deferred','pending-capture'],
      ['evict',present,{readerBusy:true},'deferred','reader-busy'],
      ['evict',present,{contention:true},'deferred','contention'],
      ['evict',present,{expected:{content:{kind:'present',generation:0,byteLength:10}}},'deferred','local-divergence'],
    ];
    for (const [action, entry, overrides, kind, reason] of cases) {
      const decision = planLifecycleConfirmation(action,inputFor(entry,overrides));
      expect(decision).toMatchObject({kind,reason});
      expect(decision).not.toHaveProperty('plan');
    }
  });

  it('returns unchanged for a fresh already-removed global-removal review and offers no controls', () => {
    const removed = makeEntry({removed:true});
    expect(planLifecycleConfirmation('remove',inputFor(removed))).toEqual({kind:'unchanged'});
    expect(removed.canOpen).toBe(false);
    expect(removed.transfer).toMatchObject({kind:'none',reason:'removed'});
    for (const action of ['download','redownload','verify-copy'] as const) {
      expect(planLifecycleConfirmation(action,inputFor(removed))).toMatchObject({kind:'refused'});
    }
  });

  it('rejects stale expected state and never starts transfer or implicit verification', () => {
    const present = makeEntry();
    const readBody = vi.fn(async () => new ArrayBuffer(1));
    const provider = vi.fn(async () => new Uint8Array());
    const input = Object.assign(inputFor(present,{expected:{metadata:{...metadata,title:'Stale'}}}),{
      readBody,provider,
    });
    const decision = planLifecycleConfirmation('verify-copy',input);
    expect(decision).toEqual({
      kind:'deferred',reason:'local-divergence',message:'Local changes differ. Review again.',
    });
    expect(readBody).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
  });
});

describe('content lifecycle purity', () => {
  it('has no runtime platform, provider, SQLite or Svelte imports', () => {
    const source = readFileSync(new URL('./content-lifecycle.ts', import.meta.url), 'utf8');
    const withoutTypeImports = source.replace(/import\s+type\b[\s\S]*?from\s+['"][^'"]+['"];?/g, '');
    const imports = [...withoutTypeImports.matchAll(/import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g)]
      .map(match => match[1])
      .filter((specifier): specifier is string => specifier !== undefined);
    expect(imports.length).toBeGreaterThan(0);
    for (const specifier of imports) {
      expect(specifier).not.toMatch(/^(?:svelte|@tauri-apps|@zip\.js|fflate|sqlite|node:|\.\.\/storage|\.\/native-|.*provider)/);
    }
    expect(source).not.toMatch(/\bfetch\s*\(/);
  });

  it('removes the old lifecycle copy table and obsolete restoration wording', () => {
    const source = readFileSync(new URL('./content-lifecycle.ts', import.meta.url), 'utf8');
    expect(source).not.toContain(['LIFECYCLE','COPY'].join('_'));
    const obsolete = [
      ['cannot','bring them back'].join(' '),
      ['restoration','is unavailable'].join(' '),
    ];
    for (const phrase of obsolete) {
      expect(source.toLowerCase()).not.toContain(phrase);
    }
    expect(source).not.toMatch(/provider[a-z-]*\s*[:=]\s*['"`]/i);
  });

  it('classifies missing evidence from the content origin carried by the catalog entry', () => {
    const downloaded = {...makeEntry({recoverability:{kind:'missing'}}),origin:'download' as const};
    expect(planLifecycleConfirmation('evict',inputFor(downloaded))).toMatchObject({
      kind:'refused',reason:'not-recoverable',
    });
  });
});
