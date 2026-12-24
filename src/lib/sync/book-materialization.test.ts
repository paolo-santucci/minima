/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { emptyState, type Highlight } from '../model';
import { appendChange, emptyJournal, mergeJournals } from './journal';
import { planPublicationProjection, projectBook } from './book-materialization';

const id = 'a'.repeat(64), key = id + '/book';
const uuid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const original = {title:'Title',author:'Author',filename:'a.epub'};
const edited = {...original,title:'Remote'};
const initial = () => appendChange(emptyJournal(),{kind:'book',bookId:id,value:original},uuid(1),[]);
const changed = () => appendChange(initial(),{kind:'book',bookId:id,value:edited},uuid(2),[uuid(1)]);

describe('remote book projection',()=>{
  it('projects heads that differ only in sources as one update of the unchanged four fields',()=>{
    const link = (path: string) => ({...original,sources:[{path,revision:'r',size:1}]});
    const a = appendChange(initial(),{kind:'book',bookId:id,value:link('a.epub')},uuid(2),[uuid(1)]);
    const b = appendChange(initial(),{kind:'book',bookId:id,value:link('b.epub')},uuid(3),[uuid(1)]);
    const plan = projectBook(mergeJournals(a,b),id,{id,...original},{[key]:uuid(1)});
    expect(plan).toMatchObject({kind:'update',book:{id,...original}});
  });
  it('plans a new download without acknowledging a remote operation',()=>{
    const observed = {};
    expect(projectBook(initial(),id,null,observed)).toEqual({
      kind:'download',book:{id,...original},observedOperation:uuid(1),
    });
    expect(observed).toEqual({});
  });
  it('updates metadata only when the local book matches its observed version',()=>{
    const local = {id,...original};
    expect(projectBook(changed(),id,local,{[key]:uuid(1)})).toEqual({
      kind:'update',book:{id,...edited},observedOperation:uuid(2),
    });
    expect(local.title).toBe('Title');
    expect(projectBook(changed(),id,{id,...edited},{[key]:uuid(2)})).toEqual({kind:'unchanged'});
  });
  it('preserves local divergence and unobserved catalog entries',()=>{
    expect(projectBook(changed(),id,{id,...original,title:'Local'},{[key]:uuid(1)}))
      .toEqual({kind:'deferred',reason:'local-divergence'});
    expect(projectBook(initial(),id,{id,...original},{})).toEqual({kind:'deferred',reason:'local-divergence'});
  });
  it('does not restore a previously observed missing book implicitly',()=>{
    expect(projectBook(changed(),id,null,{[key]:uuid(1)}))
      .toEqual({kind:'deferred',reason:'previously-observed-absence'});
  });
  it('defers tombstones and concurrent edit/delete heads without deleting or downloading',()=>{
    const deleted = appendChange(initial(),{kind:'book',bookId:id,value:null},uuid(3),[uuid(1)]);
    const conflict = appendChange(deleted,{kind:'book',bookId:id,value:edited},uuid(2),[uuid(1)]);
    expect(projectBook(deleted,id,{id,...original},{[key]:uuid(1)})).toEqual({kind:'deferred',reason:'tombstone'});
    expect(projectBook(conflict,id,null,{})).toEqual({kind:'deferred',reason:'conflict'});
  });
  it('distinguishes missing history from invalid identities or observed mappings',()=>{
    expect(projectBook(emptyJournal(),id,null,{})).toEqual({kind:'unchanged'});
    expect(()=>projectBook(initial(),'invalid',null,{})).toThrow('identity');
    expect(()=>projectBook(initial(),id,{id:'b'.repeat(64),...original},{})).toThrow('identity');
    expect(()=>projectBook(initial(),id,null,{[key]:uuid(99)})).toThrow('observed');
  });
});

describe('combined publication projection planning',()=>{
  const h1 = uuid(100), h2 = uuid(101);
  const h1key = id + '/highlight/' + h1, h2key = id + '/highlight/' + h2;
  const originalOne: Highlight = {id:h1,cfi:'epubcfi(/6/2)',section:0,
    chapter:'One',offset:0,text:'Quote one',note:'Original one',createdAt:'2026-12-08'};
  const originalTwo: Highlight = {id:h2,cfi:'epubcfi(/6/2)',section:1,
    chapter:'Two',offset:4,text:'Quote two',note:'Original two',createdAt:'2026-12-08'};
  const editedOne = {...originalOne,note:'Remote one'};
  const editedTwo = {...originalTwo,note:'Remote two'};
  const localMetadata = {id,...original};
  const localState = (highlights = [originalOne,originalTwo]) => ({
    ...emptyState(id),cfi:'epubcfi(/6/4)',wordsPerMinute:280,highlights,
  });
  const expected = (metadata = localMetadata, state = localState()) => ({
    metadata,state,content:{kind:'present' as const,generation:1,byteLength:128},removed:false,
  });
  const combinedJournal = () => {
    const bookInitial = initial();
    const highlights = appendChange(
      appendChange(bookInitial,{kind:'highlight',bookId:id,highlightId:h1,value:originalOne},uuid(2),[]),
      {kind:'highlight',bookId:id,highlightId:h2,value:originalTwo},uuid(3),[]);
    const withEdits = appendChange(
      appendChange(
        appendChange(highlights,{kind:'book',bookId:id,value:edited},uuid(4),[uuid(1)]),
        {kind:'highlight',bookId:id,highlightId:h1,value:editedOne},uuid(5),[uuid(2)]),
      {kind:'highlight',bookId:id,highlightId:h2,value:editedTwo},uuid(6),[uuid(3)]);
    return appendChange(withEdits,{kind:'progress',bookId:id,deviceId:uuid(90),
      value:{cfi:'epubcfi(/6/99)',wordsPerMinute:500,readAt:'2026-12-14T00:00:00Z'}},uuid(7),[]);
  };
  const observed = () => ({[key]:uuid(1),[h1key]:uuid(2),[h2key]:uuid(3)});

  it('plans metadata and all unambiguous highlights in one unit with observations',()=>{
    const state = localState();
    const rows = expected(localMetadata,state);
    const plan = planPublicationProjection({journal:combinedJournal(),bookId:id,revision:7,
      expected:rows,observed:observed()});
    expect(plan.result).toEqual({
      bookId:id,
      outcome:{kind:'applied',revision:8},
      entities:[
        {entityKey:key,outcome:{kind:'applied',revision:8}},
        {entityKey:h1key,outcome:{kind:'applied',revision:8}},
        {entityKey:h2key,outcome:{kind:'applied',revision:8}},
      ],
    });
    expect(plan.projection).toEqual({
      kind:'live',bookHeadId:uuid(4),
      highlightHeads:[
        {highlightId:h1,operationId:uuid(5)},
        {highlightId:h2,operationId:uuid(6)},
      ],
      nextMetadata:{id,...edited},
      nextState:{...state,highlights:[editedOne,editedTwo]},
    });
    expect(plan.highlightChanges).toEqual([
      {highlightId:h1,operationId:uuid(5),value:editedOne},
      {highlightId:h2,operationId:uuid(6),value:editedTwo},
    ]);
    expect(plan.observedUpdates).toEqual({[key]:uuid(4),[h1key]:uuid(5),[h2key]:uuid(6)});
    expect(plan.nextMetadata).toEqual({id,...edited});
    expect(plan.nextState).toEqual({...state,highlights:[editedOne,editedTwo]});
    expect(plan.removed).toBe(false);
    expect(state.cfi).toBe('epubcfi(/6/4)');
    expect(state.wordsPerMinute).toBe(280);
    expect(state.highlights).toEqual([originalOne,originalTwo]);
  });

  it('defers the whole publication on ambiguous highlight heads without observation advance',()=>{
    const ambiguous = appendChange(
      appendChange(
        appendChange(combinedJournal(),{kind:'highlight',bookId:id,highlightId:h1,value:editedOne},uuid(8),[uuid(2)]),
        {kind:'highlight',bookId:id,highlightId:h1,value:{...originalOne,note:'Other'}},uuid(9),[uuid(2)]),
      {kind:'highlight',bookId:id,highlightId:h2,value:editedTwo},uuid(10),[uuid(3)]);
    const rows = expected();
    const plan = planPublicationProjection({journal:ambiguous,bookId:id,revision:7,
      expected:rows,observed:observed()});
    expect(plan.result.outcome).toEqual({kind:'deferred',reason:'annotation-conflict'});
    expect(plan.projection).toBeNull();
    expect(plan.observedUpdates).toEqual({});
    expect(plan.highlightChanges).toEqual([]);
    expect(plan.nextState).toBe(rows.state);
    expect(plan.result.entities.find(entity => entity.entityKey === h1key)?.outcome)
      .toEqual({kind:'deferred',reason:'annotation-conflict'});
    expect(plan.result.entities.every(entity =>
      entity.outcome.kind === 'deferred' && entity.outcome.reason === 'annotation-conflict')).toBe(true);
  });

  it('defers divergent, mismatched and omitted changed highlights as one publication',()=>{
    const divergentState = localState([{...originalOne,note:'Local'},originalTwo]);
    const divergent = planPublicationProjection({journal:combinedJournal(),bookId:id,revision:7,
      expected:expected(localMetadata,divergentState),observed:observed()});
    expect(divergent.result.outcome).toEqual({kind:'deferred',reason:'local-divergence'});
    expect(divergent.projection).toBeNull();
    expect(divergent.observedUpdates).toEqual({});
    expect(divergent.result.entities.find(entity => entity.entityKey === h1key)?.outcome)
      .toEqual({kind:'deferred',reason:'local-divergence'});

    const mismatched = planPublicationProjection({journal:combinedJournal(),bookId:id,revision:7,
      expected:expected(),observed:{...observed(),[h1key]:uuid(99)}});
    expect(mismatched.result.outcome).toEqual({kind:'deferred',reason:'local-divergence'});
    expect(mismatched.observedUpdates).toEqual({});
    expect(mismatched.result.entities.find(entity => entity.entityKey === h1key)?.outcome)
      .toEqual({kind:'deferred',reason:'local-divergence'});

    const omitted = planPublicationProjection({journal:combinedJournal(),bookId:id,revision:7,
      expected:expected(),observed:observed(),
      highlightHeads:[{highlightId:h1,operationId:uuid(5)}]});
    expect(omitted.result.outcome).toEqual({kind:'deferred',reason:'local-divergence'});
    expect(omitted.projection).toBeNull();
    expect(omitted.observedUpdates).toEqual({});
    expect(omitted.result.entities.find(entity => entity.entityKey === h2key)?.outcome)
      .toEqual({kind:'deferred',reason:'local-divergence'});
  });

  it('plans a sole book tombstone while retaining local metadata and reading state',()=>{
    const withSharedHighlight = appendChange(
      appendChange(initial(),{kind:'highlight',bookId:id,highlightId:h1,value:originalOne},uuid(2),[]),
      {kind:'highlight',bookId:id,highlightId:h1,value:editedOne},uuid(5),[uuid(2)]);
    const tombstone = appendChange(withSharedHighlight,
      {kind:'book',bookId:id,value:null},uuid(9),[uuid(1)]);
    const state = localState([originalOne]);
    const rows = expected(localMetadata,state);
    const plan = planPublicationProjection({journal:tombstone,bookId:id,revision:7,
      expected:rows,observed:{[key]:uuid(1),[h1key]:uuid(2)}});
    expect(plan.result.outcome).toEqual({kind:'applied',revision:8});
    expect(plan.projection).toEqual({kind:'tombstone',bookHeadId:uuid(9)});
    expect(plan.removed).toBe(true);
    expect(plan.nextMetadata).toEqual(localMetadata);
    expect(plan.nextState).toBe(state);
    expect(plan.highlightChanges).toEqual([]);
    expect(plan.observedUpdates).toEqual({[key]:uuid(9)});
    expect(plan.result.entities).toEqual([
      {entityKey:key,outcome:{kind:'applied',revision:8}},
    ]);
  });

  it('refuses competing book heads and defers a later live head with mismatched retained metadata',()=>{
    const competing = appendChange(
      appendChange(initial(),{kind:'book',bookId:id,value:edited},uuid(2),[uuid(1)]),
      {kind:'book',bookId:id,value:null},uuid(9),[uuid(1)]);
    const conflict = planPublicationProjection({journal:competing,bookId:id,revision:7,
      expected:expected(),observed:{[key]:uuid(1)}});
    expect(conflict.result.outcome).toEqual({kind:'refused',reason:'book-conflict'});
    expect(conflict.projection).toBeNull();
    expect(conflict.observedUpdates).toEqual({});
    expect(conflict.result.entities.find(entity => entity.entityKey === key)?.outcome)
      .toEqual({kind:'refused',reason:'book-conflict'});

    const restored = appendChange(
      appendChange(initial(),{kind:'book',bookId:id,value:null},uuid(9),[uuid(1)]),
      {kind:'book',bookId:id,value:edited},uuid(10),[uuid(9)]);
    const removedRows = {...expected(),removed:true};
    const blocked = planPublicationProjection({journal:restored,bookId:id,revision:7,
      expected:removedRows,observed:{[key]:uuid(9)}});
    expect(blocked.result.outcome).toEqual({kind:'deferred',reason:'local-divergence'});
    expect(blocked.projection).toBeNull();
    expect(blocked.removed).toBe(true);
    expect(blocked.observedUpdates).toEqual({});
    expect(blocked.result.entities.find(entity => entity.entityKey === key)?.outcome)
      .toEqual({kind:'deferred',reason:'local-divergence'});
  });

  const tombstoneAndRestored = (value = original) => appendChange(
    appendChange(initial(),{kind:'book',bookId:id,value:null},uuid(9),[uuid(1)]),
    {kind:'book',bookId:id,value},uuid(10),[uuid(9)]);

  it('applies a sole live descendant of the observed tombstone with matching metadata',()=>{
    const state = localState();
    const rows = {...expected(localMetadata,state),removed:true};
    const plan = planPublicationProjection({journal:tombstoneAndRestored(),bookId:id,revision:7,
      expected:rows,observed:{[key]:uuid(9)}});
    expect(plan.result).toEqual({
      bookId:id,
      outcome:{kind:'applied',revision:8},
      entities:[{entityKey:key,outcome:{kind:'applied',revision:8}}],
    });
    expect(plan.projection).toEqual({
      kind:'live',bookHeadId:uuid(10),highlightHeads:[],
      nextMetadata:{id,...original},
      nextState:state,
    });
    expect(plan.removed).toBe(false);
    expect(plan.observedUpdates).toEqual({[key]:uuid(10)});
    expect(plan.nextMetadata).toEqual({id,...original});
    expect(plan.nextState).toBe(state);
    expect(plan.highlightChanges).toEqual([]);
  });

  it('defers restored descendants with null, mismatched or ancestor-mismatched metadata',()=>{
    const nullMetadata = planPublicationProjection({
      journal:tombstoneAndRestored(),bookId:id,revision:7,
      expected:{...expected(),metadata:null,removed:true},
      observed:{[key]:uuid(9)},
    });
    expect(nullMetadata.result.outcome).toEqual({kind:'deferred',reason:'local-divergence'});
    expect(nullMetadata.removed).toBe(true);
    expect(nullMetadata.observedUpdates).toEqual({});

    const ancestorMismatch = planPublicationProjection({
      journal:tombstoneAndRestored(edited),bookId:id,revision:7,
      expected:{...expected({id,...edited}),removed:true},
      observed:{[key]:uuid(9)},
    });
    expect(ancestorMismatch.result.outcome).toEqual({kind:'deferred',reason:'local-divergence'});
    expect(ancestorMismatch.projection).toBeNull();
    expect(ancestorMismatch.removed).toBe(true);
    expect(ancestorMismatch.observedUpdates).toEqual({});
  });

  it('refuses missing, foreign or non-descendant observed tombstones as removed',()=>{
    const withHighlight = appendChange(tombstoneAndRestored(),
      {kind:'highlight',bookId:id,highlightId:h1,value:originalOne},uuid(2),[]);
    for (const observed of [
      {} as Record<string,string>,
      {[key]:uuid(77)},
      {[key]:uuid(2)},
    ]) {
      const plan = planPublicationProjection({journal:withHighlight,bookId:id,revision:7,
        expected:{...expected(),removed:true},observed});
      expect(plan.result.outcome).toEqual({kind:'refused',reason:'removed'});
      expect(plan.projection).toBeNull();
      expect(plan.removed).toBe(true);
      expect(plan.observedUpdates).toEqual({});
      expect(plan.result.entities.find(entity => entity.entityKey === key)?.outcome)
        .toEqual({kind:'refused',reason:'removed'});
    }

    const liveObserved = planPublicationProjection({journal:changed(),bookId:id,revision:7,
      expected:{...expected({id,...edited}),removed:true},observed:{[key]:uuid(1)}});
    expect(liveObserved.result.outcome).toEqual({kind:'refused',reason:'removed'});
    expect(liveObserved.removed).toBe(true);
    expect(liveObserved.observedUpdates).toEqual({});

    const noHead = planPublicationProjection({journal:emptyJournal(),bookId:id,revision:7,
      expected:{...expected(),removed:true},observed:{}});
    expect(noHead.result.outcome).toEqual({kind:'refused',reason:'removed'});
    expect(noHead.projection).toBeNull();
    expect(noHead.removed).toBe(true);
    expect(noHead.observedUpdates).toEqual({});
  });

  it('refuses two live book heads without weakening the tombstone rule',()=>{
    const twoLive = appendChange(
      appendChange(initial(),{kind:'book',bookId:id,value:edited},uuid(2),[uuid(1)]),
      {kind:'book',bookId:id,value:{...original,author:'Other'}},uuid(3),[uuid(1)]);
    const plan = planPublicationProjection({journal:twoLive,bookId:id,revision:7,
      expected:expected({id,...edited}),observed:{[key]:uuid(1)}});
    expect(plan.result.outcome).toEqual({kind:'refused',reason:'book-conflict'});
    expect(plan.projection).toBeNull();
    expect(plan.removed).toBe(false);
    expect(plan.observedUpdates).toEqual({});
    expect(plan.result.entities.find(entity => entity.entityKey === key)?.outcome)
      .toEqual({kind:'refused',reason:'book-conflict'});
  });

  it('reports unchanged only when every observed value already equals its head',()=>{
    const journal = appendChange(
      appendChange(
        appendChange(initial(),{kind:'book',bookId:id,value:edited},uuid(4),[uuid(1)]),
        {kind:'highlight',bookId:id,highlightId:h1,value:editedOne},uuid(5),[]),
      {kind:'book',bookId:id,value:edited},uuid(6),[uuid(4)]);
    // The last operation is a causally newer book head with the same metadata;
    // observing head 6 makes the publication and highlight unchanged.
    const state = localState([editedOne]);
    const rows = expected({id,...edited},state);
    const plan = planPublicationProjection({journal,bookId:id,revision:7,expected:rows,
      observed:{[key]:uuid(6),[h1key]:uuid(5)}});
    expect(plan.result.outcome).toEqual({kind:'unchanged',revision:7});
    expect(plan.projection).toBeNull();
    expect(plan.observedUpdates).toEqual({});
    expect(plan.highlightChanges).toEqual([]);
    expect(plan.nextMetadata).toEqual({id,...edited});
    expect(plan.nextState).toBe(state);
    expect(plan.result.entities).toEqual([
      {entityKey:key,outcome:{kind:'unchanged',revision:7}},
      {entityKey:h1key,outcome:{kind:'unchanged',revision:7}},
    ]);
  });
});

describe('purity',()=>{
  function runtimeSpecifiers(source: string): string[] {
    const statements = source.match(/^(?:import|export)\s[^;]*;$/gm) ?? [];
    const result: string[] = [];
    for (const statement of statements) {
      if (/^(?:import|export)\s+type\b/.test(statement)) continue;
      const from = statement.match(/\bfrom\s+['"]([^'"]+)['"]/);
      if (from) {
        result.push(from[1] as string);
        continue;
      }
      const sideEffect = statement.match(/^import\s+['"]([^'"]+)['"]\s*;$/);
      if (sideEffect) result.push(sideEffect[1] as string);
    }
    return result;
  }

  function forbiddenRuntimeSpecifiers(source: string): string[] {
    return runtimeSpecifiers(source).filter(specifier =>
      /svelte|@tauri-apps|sqlite|provider-sdk|provider-session|native-http|native-repository|publication-providers/i
        .test(specifier),
    );
  }

  it('keeps both projection modules free of runtime platform imports',()=>{
    for (const file of ['./book-materialization.ts','./materialization.ts']) {
      const source = readFileSync(new URL(file, import.meta.url),'utf8');
      expect(forbiddenRuntimeSpecifiers(source)).toEqual([]);
      expect(source).not.toMatch(/@tauri-apps|\bsqlite\b|\bsvelte\b|\bdocument\.|\bwindow\./i);
      expect(source).toMatch(/^\/\* SPDX-License-Identifier: MPL-2\.0 \*\/$/m);
    }
  });

  it('proves the import detector catches a deliberately forbidden fixture',()=>{
    const fixture = [
      "import { invoke } from '@tauri-apps/api/core';",
      "import { writable } from 'svelte/store';",
      "import Database from 'sqlite';",
      "import { provider } from './provider-sdk';",
      "import type { BookMetadata } from '../model';",
      "import { sameHighlight } from './materialization-contract';",
    ].join('\n');
    expect(forbiddenRuntimeSpecifiers(fixture)).toEqual([
      '@tauri-apps/api/core',
      'svelte/store',
      'sqlite',
      './provider-sdk',
    ]);
  });
});
