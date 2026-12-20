/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { BookMetadata } from '../model';
import type { Expected } from './materialization-contract';
import {
  catalogEntryEligibility,
  type CatalogAvailabilityEntry,
} from './catalog-availability';
import {
  LIFECYCLE_COPY,
  classifyEvictionEvidence,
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

describe('content lifecycle confirmation plans', () => {
  it('produces distinct download and redownload confirmations bound to the live head', () => {
    const remoteOnly = makeEntry({
      local:'absent',localMetadata:null,observedOperation:null,
      content:{kind:'absent',generation:null},
    });
    const download = planLifecycleConfirmation('download',inputFor(remoteOnly));
    expect(download).toMatchObject({
      kind:'confirm',
      plan:{
        action:'download',bookId:BOOK_ID,revision:7,
        title:LIFECYCLE_COPY.download.title,
        consequence:LIFECYCLE_COPY.download.consequence,
        confirmLabel:LIFECYCLE_COPY.download.confirmLabel,
        cancelLabel:'Cancel',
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
        consequence:LIFECYCLE_COPY.redownload.consequence,
        exactHeads:[HEAD],
        request:{
          command:'redownload_sync_content',bookId:BOOK_ID,revision:7,
          expected:expectedFor(evicted),bookHeadId:HEAD,
        },
      },
    });
    expect(LIFECYCLE_COPY.download.consequence).not.toBe(LIFECYCLE_COPY.redownload.consequence);
  });

  it('produces separate eviction and global-removal plans with retained-data consequences', () => {
    const present = makeEntry();
    const eviction = planLifecycleConfirmation('evict',inputFor(present,{origin:'import'}));
    expect(eviction).toMatchObject({
      kind:'confirm',
      plan:{
        action:'evict',
        title:LIFECYCLE_COPY.evict.title,
        consequence:LIFECYCLE_COPY.evict.consequence,
        confirmLabel:LIFECYCLE_COPY.evict.confirmLabel,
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
    expect(LIFECYCLE_COPY.evict.consequence).toContain('cached book bytes');
    expect(LIFECYCLE_COPY.evict.consequence).toContain('remote copy is not deleted');
    expect(LIFECYCLE_COPY.evict.consequence).not.toContain('no restoration');

    const removal = planLifecycleConfirmation('remove',inputFor(present,{origin:'import'}));
    expect(removal).toMatchObject({
      kind:'confirm',
      plan:{
        action:'remove',
        title:LIFECYCLE_COPY.remove.title,
        consequence:LIFECYCLE_COPY.remove.consequence,
        confirmLabel:LIFECYCLE_COPY.remove.confirmLabel,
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
    expect(LIFECYCLE_COPY.remove.consequence).toContain('Local data and remote objects are retained');
    expect(LIFECYCLE_COPY.remove.consequence).toContain('no restoration');
    expect(LIFECYCLE_COPY.remove.consequence).toContain('user-facing access');
    expect(LIFECYCLE_COPY.remove.consequence).not.toBe(LIFECYCLE_COPY.evict.consequence);
  });

  it('binds global removal to the exact complete conflict head set', () => {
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
        title:LIFECYCLE_COPY['verify-copy'].title,
        consequence:LIFECYCLE_COPY['verify-copy'].consequence,
        confirmLabel:LIFECYCLE_COPY['verify-copy'].confirmLabel,
        siblingControl:{
          placement:'outside-row-open-control',siblingOfOpen:true,mutuallyExclusiveWith:null,
        },
        exactHeads:[HEAD],
        request:{command:'verify_sync_recoverability',bookId:BOOK_ID,revision:7,bookHeadId:HEAD},
      },
    });
    expect(LIFECYCLE_COPY['verify-copy'].consequence).toContain('authorized foreground connection');
    expect(LIFECYCLE_COPY['verify-copy'].consequence).toContain('does not synchronize the journal');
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

describe('source-backed books', () => {
  const listed = (overrides: FactsInput = {}): CatalogAvailabilityEntry =>
    ({...makeEntry(overrides),listedSource:true});

  it('plans no verification, so no missing copy is reported, without a minima copy', () => {
    const decision = planLifecycleConfirmation('verify-copy',
      inputFor(listed({recoverability:{kind:'missing'}})));
    expect(decision).toMatchObject({kind:'refused',reason:'unavailable'});
    expect(decision).not.toHaveProperty('plan');
  });

  it('still requires verified copy evidence to evict', () => {
    expect(planLifecycleConfirmation('evict',
      inputFor(listed({recoverability:{kind:'missing'}}),{origin:'import'}))).toMatchObject({
      kind:'refused',reason:'only-known-copy',
    });
    expect(planLifecycleConfirmation('evict',inputFor(listed()))).toMatchObject({
      kind:'confirm',plan:{request:{command:'evict_sync_content',evidenceId:EVIDENCE}},
    });
  });
});

describe('lifecycle refusals and deferrals', () => {
  it('refuses or defers ineligible states without producing a confirmation plan', () => {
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

  it('classifies missing evidence from the content origin carried by the catalog entry', () => {
    const downloaded = {...makeEntry({recoverability:{kind:'missing'}}),origin:'download' as const};
    expect(planLifecycleConfirmation('evict',inputFor(downloaded))).toMatchObject({
      kind:'refused',reason:'not-recoverable',
    });
  });
});
