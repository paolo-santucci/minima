/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Journal, Operation } from './journal';
import { remoteCatalog } from './remote-catalog';

const LIVE = 'a'.repeat(64);
const CONFLICT = 'b'.repeat(64);
const DELETED = 'c'.repeat(64);
const HEAD_1 = '11111111-1111-4111-8111-111111111111';
const HEAD_2 = '22222222-2222-4222-8222-222222222222';
const HEAD_3 = '33333333-3333-4333-8333-333333333333';
const HEAD_4 = '44444444-4444-4444-8444-444444444444';
const HEAD_5 = '55555555-5555-4555-8555-555555555555';

const NO_FACTS = {published:null,series:null,seriesIndex:null};

function bookValue(title: string) {
  return {title,author:'Author',filename:'book.epub'};
}

function journalWith(operations: Operation[]): Journal {
  return {version:2,operations};
}

describe('remote catalog projection', () => {
  it('retains every causal head, labels conflicts and tombstones, and orders by identity', () => {
    const journal = journalWith([
      {kind:'book',bookId:LIVE,id:HEAD_1,parents:[],value:bookValue('Live')},
      {kind:'book',bookId:CONFLICT,id:HEAD_2,parents:[],value:bookValue('Live conflict')},
      {kind:'book',bookId:CONFLICT,id:HEAD_3,parents:[],value:null},
      {kind:'book',bookId:DELETED,id:HEAD_4,parents:[],value:null},
      {
        kind:'highlight',bookId:LIVE,highlightId:HEAD_5,id:HEAD_5,parents:[],value:{
          id:HEAD_5,cfi:'NOTE_SENTINEL',section:0,chapter:'ANCHOR_SENTINEL',offset:0,
          text:'QUOTE_SENTINEL',note:'BYTES_SENTINEL',createdAt:'2026-12-14T00:00:00Z',
        },
      },
    ]);
    const observed = {
      [LIVE + '/book']:HEAD_1,
      [LIVE + '/highlight/' + HEAD_5]:HEAD_5,
    };
    const entries = remoteCatalog(journal,observed);
    expect(entries).toEqual([
      {bookId:LIVE,status:'live',observedOperation:HEAD_1,
        versions:[{operationId:HEAD_1,metadata:{id:LIVE,...bookValue('Live')},facts:NO_FACTS}]},
      {bookId:CONFLICT,status:'conflict',observedOperation:null,
        versions:[
          {operationId:HEAD_2,metadata:{id:CONFLICT,...bookValue('Live conflict')},facts:NO_FACTS},
          {operationId:HEAD_3,metadata:null},
        ]},
      {bookId:DELETED,status:'tombstone',observedOperation:null,
        versions:[{operationId:HEAD_4,metadata:null}]},
    ]);
    const serialized = JSON.stringify(entries);
    for (const sentinel of ['NOTE_SENTINEL','ANCHOR_SENTINEL','QUOTE_SENTINEL','BYTES_SENTINEL']) {
      expect(serialized).not.toContain(sentinel);
    }
  });

  it('carries what tells two versions with one title apart', () => {
    const facts = {published:'1999',series:'Saga',seriesIndex:2};
    const journal = journalWith([{kind:'book',bookId:LIVE,id:HEAD_1,parents:[],value:{...bookValue('Live'),...facts}}]);
    expect(remoteCatalog(journal,{})[0].versions[0].facts).toEqual(facts);
  });

  it('returns an empty catalog for an empty journal and does not mutate inputs', () => {
    const journal = journalWith([]);
    expect(remoteCatalog(journal,{})).toEqual([]);
    const ops = [{kind:'book',bookId:LIVE,id:HEAD_1,parents:[],value:bookValue('Live')}] as Operation[];
    const input = journalWith(ops);
    remoteCatalog(input,{});
    expect(input.operations).toHaveLength(1);
  });

  it('rejects an observed version that does not belong to the book entity', () => {
    const journal = journalWith([
      {kind:'book',bookId:LIVE,id:HEAD_1,parents:[],value:bookValue('Live')},
      {
        kind:'highlight',bookId:LIVE,highlightId:HEAD_5,id:HEAD_5,parents:[],value:{
          id:HEAD_5,cfi:'epubcfi(/6/2)',section:0,chapter:'One',offset:0,
          text:'Text',note:'',createdAt:'2026-12-14T00:00:00Z',
        },
      },
    ]);
    expect(() => remoteCatalog(journal,{[LIVE + '/book']:HEAD_5}))
      .toThrow('Invalid observed book version');
    expect(() => remoteCatalog(journal,{[LIVE + '/book']:HEAD_4}))
      .toThrow('Invalid observed book version');
  });

  it('has no runtime platform, provider, SQLite or Svelte imports', () => {
    const source = readFileSync(new URL('./remote-catalog.ts', import.meta.url), 'utf8');
    const withoutTypeImports = source.replace(/import\s+type\b[\s\S]*?from\s+['"][^'"]+['"];?/g, '');
    const imports = [...withoutTypeImports.matchAll(/import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g)]
      .map(match => match[1])
      .filter((specifier): specifier is string => specifier !== undefined);
    expect(imports.length).toBeGreaterThan(0);
    for (const specifier of imports) {
      expect(specifier).not.toMatch(/^(?:svelte|@tauri-apps|@zip\.js|fflate|sqlite|node:|\.\.\/storage|\.\/native-|.*provider)/);
    }
  });
});
