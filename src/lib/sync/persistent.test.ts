/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import {
  PersistentJournalRepository,
  type PendingSnapshot,
  type PublicationCommitResult,
  type PublicationStorageRequest,
  type StorageSnapshot,
  type SyncStorage,
} from './persistent';
import type { CycleControl } from './engine';
import { appendChange, decodeJournal, emptyJournal, encodeJournal, entityKey, heads, withBookDefaults, type BookDescription, type Change, type Journal } from './journal';
import {
  sameBookMetadata,
  sameExpected,
  sameReadingState,
  type Availability,
  type Expected,
} from './materialization-contract';
import type { PublicationProjectionPlan } from './book-materialization';
import { emptyState, type ReadingState, type Highlight, type BookMetadata } from '../model';
const uuid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const bookId = 'a'.repeat(64), highlightId = uuid(100);
const highlight: Highlight = {id:highlightId,cfi:'epubcfi(/6/2)',section:0,chapter:'One',offset:0,text:'Quote',note:'Original',createdAt:'2026-12-08'};
const state = (highlights: Highlight[] = [highlight]): ReadingState => ({id:bookId,cfi:'epubcfi(/6/2)',highlights,wordsPerMinute:225});
type Row = {
  metadata: BookMetadata | null;
  state: ReadingState | null;
  content: Availability | null;
  removed: boolean;
};
type Snapshot = {
  revision: number;
  sequence: number;
  document: string | null;
  outbox: PendingSnapshot[];
  rows: Record<string, Row>;
  observed: Record<string, string> | null;
};
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
class Storage implements SyncStorage {
  revision=0; document:string|null=null; sequence=0;
  rejectNext=false; failNext=false; contentionNext=false;
  injectedEchoes: PendingSnapshot[]=[];
  private outboxRows: PendingSnapshot[]=[];
  private rows=new Map<string, Row>();
  applied: ReadingState | null=null;
  expectedState: ReadingState | null | undefined;
  appliedBook: BookMetadata | null=null;
  get pending(): PendingSnapshot | null { return this.outboxRows[0] ?? null; }
  set pending(value: PendingSnapshot | null) { this.outboxRows = value ? [clone(value)] : []; }
  seed(bookId: string, row: Partial<Row>) {
    this.rows.set(bookId, {
      metadata: row.metadata === undefined ? null : clone(row.metadata),
      state: row.state === undefined ? null : clone(row.state),
      content: row.content === undefined ? null : clone(row.content),
      removed: row.removed ?? false,
    });
  }
  row(bookId: string): Row | null {
    const value = this.rows.get(bookId);
    return value ? clone(value) : null;
  }
  updateRow(bookId: string, patch: Partial<Row>) {
    const current = this.rows.get(bookId);
    if (!current) throw new Error('Missing canonical row');
    this.rows.set(bookId, {
      metadata: patch.metadata === undefined ? clone(current.metadata) : clone(patch.metadata),
      state: patch.state === undefined ? clone(current.state) : clone(patch.state),
      content: patch.content === undefined ? clone(current.content) : clone(patch.content),
      removed: patch.removed ?? current.removed,
    });
  }
  expected(bookId: string): Expected {
    const value = this.rows.get(bookId);
    return {
      metadata: value?.metadata ? clone(value.metadata) : null,
      state: value?.state ? clone(value.state) : null,
      content: value?.content ? clone(value.content) : null,
      removed: value?.removed ?? false,
    };
  }
  snapshot(): Snapshot {
    const rows: Record<string, Row> = {};
    for (const key of [...this.rows.keys()].sort()) {
      const row = this.rows.get(key);
      if (row) rows[key] = clone(row);
    }
    let observed: Record<string,string> | null = null;
    if (this.document !== null) {
      const parsed = JSON.parse(this.document) as { observed?: Record<string,string> };
      observed = parsed.observed ? clone(parsed.observed) : null;
    }
    return {
      revision: this.revision,
      sequence: this.sequence,
      document: this.document,
      outbox: clone(this.outboxRows),
      rows,
      observed,
    };
  }
  async insertBook(revision:number, document:string, next:BookMetadata, bytes:ArrayBuffer) {
    if (this.rejectNext || this.pending || this.revision!==revision || this.appliedBook) return false;
    this.appliedBook=next; this.document=document; this.revision++;
    const current=this.rows.get(next.id);
    this.rows.set(next.id, {
      metadata:clone(next),
      state:current?.state ? clone(current.state) : null,
      content:{kind:'present',generation:0,byteLength:bytes.byteLength},
      removed:false,
    });
    return true;
  }
  async resolveBookConflict(revision:number, document:string, expected:BookMetadata, next:BookMetadata, _selectedId:string) {
    return this.applyBookMetadata(revision,document,expected,next);
  }
  async resolveRemoteBookConflict(revision:number, document:string, _bookId:string, _candidateId:string, _selectedId:string, _choice:'live' | 'deletion') {
    if (this.rejectNext || this.pending || this.revision!==revision || this.appliedBook) return false;
    this.document=document; this.revision++; return true;
  }
  async applyBookMetadata(revision:number, document:string, expected:BookMetadata, next:BookMetadata) {
    if (this.rejectNext || this.pending || this.revision!==revision || expected.id!==next.id) return false;
    this.appliedBook=next; this.document=document; this.revision++;
    const current=this.rows.get(next.id);
    this.rows.set(next.id, {
      metadata:clone(next),
      state:current?.state ? clone(current.state) : null,
      content:current?.content ? clone(current.content) : null,
      removed:current?.removed ?? false,
    });
    return true;
  }
  async applyHighlights(revision:number, document:string, expected:ReadingState | null, next:ReadingState) {
    if (this.rejectNext || this.pending || this.revision!==revision) return false;
    this.expectedState=expected;
    this.applied=next; this.document=document; this.revision++;
    const current=this.rows.get(next.id);
    if (current) this.rows.set(next.id, {...clone(current),state:clone(next)});
    return true;
  }
  async applyPublication(request: PublicationStorageRequest): Promise<PublicationCommitResult> {
    if (this.revision !== request.revision) return {kind:'deferred',reason:'stale-revision'};
    if (this.outboxRows.length) return {kind:'deferred',reason:'pending-capture'};
    const current = this.rows.get(request.bookId);
    const actual: Expected = {
      metadata: current?.metadata ? clone(current.metadata) : null,
      state: current?.state ? clone(current.state) : null,
      content: current?.content ? clone(current.content) : null,
      removed: current?.removed ?? false,
    };
    if (!sameExpected(actual, request.expected)) return {kind:'deferred',reason:'local-divergence'};
    if (this.contentionNext) {
      this.contentionNext = false;
      return {kind:'deferred',reason:'contention'};
    }
    const stagedRows = new Map<string, Row>();
    for (const [key, row] of this.rows) stagedRows.set(key, clone(row));
    const previous = stagedRows.get(request.bookId) ?? null;
    const { projection } = request;
    const nextRow: Row = projection.kind === 'live'
      ? {
        metadata: clone(projection.nextMetadata),
        state: projection.nextState === null ? null : clone(projection.nextState),
        content: previous?.content ? clone(previous.content) : {kind:'absent',generation:0},
        removed: false,
      }
      : {
        metadata: previous?.metadata ? clone(previous.metadata) : null,
        state: previous?.state ? clone(previous.state) : null,
        content: previous?.content ? clone(previous.content) : null,
        removed: true,
      };
    stagedRows.set(request.bookId, nextRow);
    const metadataChanged = !sameBookMetadata(previous?.metadata ?? null, nextRow.metadata);
    const stateChanged = !sameReadingState(previous?.state ?? null, nextRow.state);
    let nextSequence = this.sequence;
    const stagedOutbox = this.outboxRows.map(entry => clone(entry));
    const stageEcho = (kind: PendingSnapshot['kind']) => {
      stagedOutbox.push({
        sequence: ++nextSequence,
        kind,
        bookId: request.bookId,
        payload: '{}',
        capturedAt: '2026-12-14T00:00:00.000Z',
      });
    };
    if (metadataChanged) stageEcho('book');
    if (stateChanged) stageEcho('state');
    for (const echo of this.injectedEchoes) stagedOutbox.push(clone(echo));
    const remaining = stagedOutbox.filter(entry =>
      !(entry.bookId === request.bookId && (entry.kind === 'book' || entry.kind === 'state')));
    if (this.failNext) {
      this.failNext = false;
      throw new Error('storage failure');
    }
    this.rows = stagedRows;
    this.document = request.document;
    this.revision++;
    this.outboxRows = remaining;
    this.sequence = nextSequence;
    this.injectedEchoes = [];
    return {kind:'applied',revision:this.revision};
  }
  stage(value: ReadingState) {
    this.pending={sequence:++this.sequence,kind:'state',bookId,payload:JSON.stringify(value),capturedAt:'2026-12-08T10:00:00Z'};
  }
  async read(includePending: boolean): Promise<StorageSnapshot> {
    return {revision:this.revision,document:this.document,pending:includePending ? this.pending : null};
  }
  async commit(revision: number, document: string, acknowledge?: number) {
    if (this.rejectNext) { this.rejectNext=false; return false; }
    if (revision !== this.revision) return false;
    this.revision++; this.document=document;
    if (acknowledge !== undefined) this.outboxRows = this.outboxRows.filter(row => row.sequence !== acknowledge);
    return true;
  }
}
function setup() {
  const storage=new Storage(); let next=1;
  const repository=() => new PersistentJournalRepository(storage,()=>uuid(next++));
  return {storage,repository};
}
const BOOK = 'a'.repeat(64), OTHER_BOOK = 'b'.repeat(64);
const H1 = uuid(51), H2 = uuid(52), H3 = uuid(53);
const bookKey = BOOK + '/book';
const h1Key = BOOK + '/highlight/' + H1;
const h2Key = BOOK + '/highlight/' + H2;
const h3Key = BOOK + '/highlight/' + H3;
const progressKey = BOOK + '/progress/' + uuid(90);
const localBook: BookMetadata = {id:BOOK,title:'Local Title',author:'Author',filename:'a.epub'};
const remoteBook: BookMetadata = {...localBook,title:'Remote Title'};
const otherBook: BookMetadata = {id:OTHER_BOOK,title:'Other Title',author:'Other Author',filename:'b.epub'};
const originalOne: Highlight = {id:H1,cfi:'epubcfi(/6/2)',section:0,chapter:'One',offset:0,text:'Quote one',note:'Original one',createdAt:'2026-12-08'};
const originalTwo: Highlight = {id:H2,cfi:'epubcfi(/6/2)',section:1,chapter:'Two',offset:4,text:'Quote two',note:'Original two',createdAt:'2026-12-08'};
const originalThree: Highlight = {id:H3,cfi:'epubcfi(/6/2)',section:2,chapter:'Three',offset:8,text:'Quote three',note:'Original three',createdAt:'2026-12-08'};
const editedOne: Highlight = {...originalOne,note:'Remote one'};
const localState: ReadingState = {id:BOOK,cfi:'epubcfi(/6/4)',highlights:[originalOne,originalTwo,originalThree],wordsPerMinute:280};
const otherState: ReadingState = {id:OTHER_BOOK,cfi:'epubcfi(/6/8)',highlights:[],wordsPerMinute:260};
type ParsedDocument = {version:1;deviceId:string;journal:Journal;observed:Record<string,string>};
function documentFor(journal: Journal, observed: Record<string,string>, deviceId = uuid(999)): string {
  return JSON.stringify({
    version:1,
    deviceId,
    journal:JSON.parse(encodeJournal(journal)) as Journal,
    observed,
  });
}
function parseDocument(raw: string | null): ParsedDocument {
  if (raw === null) throw new Error('Missing local sync document');
  return JSON.parse(raw) as ParsedDocument;
}
function deferredResult(plan: PublicationProjectionPlan,
  reason: 'stale-revision' | 'local-divergence' | 'pending-capture' | 'contention') {
  const outcome = {kind:'deferred' as const,reason};
  return {
    bookId:plan.bookId,
    outcome,
    entities:plan.result.entities.map(entity => ({entityKey:entity.entityKey,outcome})),
  };
}
async function combinedFixture() {
  const storage = new Storage();
  const repository = new PersistentJournalRepository(storage, () => uuid(900));
  const base = appendChange(emptyJournal(),
    {kind:'book',bookId:BOOK,value:{title:localBook.title,author:localBook.author,filename:localBook.filename}},uuid(1),[]);
  const withH1 = appendChange(base,
    {kind:'highlight',bookId:BOOK,highlightId:H1,value:originalOne},uuid(2),[]);
  const withH2 = appendChange(withH1,
    {kind:'highlight',bookId:BOOK,highlightId:H2,value:originalTwo},uuid(3),[]);
  const withH3 = appendChange(withH2,
    {kind:'highlight',bookId:BOOK,highlightId:H3,value:originalThree},uuid(4),[]);
  const editedBook = appendChange(withH3,
    {kind:'book',bookId:BOOK,value:{title:remoteBook.title,author:remoteBook.author,filename:remoteBook.filename}},uuid(5),[uuid(1)]);
  const editedH1 = appendChange(editedBook,
    {kind:'highlight',bookId:BOOK,highlightId:H1,value:editedOne},uuid(6),[uuid(2)]);
  const deletedH2 = appendChange(editedH1,
    {kind:'highlight',bookId:BOOK,highlightId:H2,value:null},uuid(7),[uuid(3)]);
  const withProgress = appendChange(deletedH2,
    {kind:'progress',bookId:BOOK,deviceId:uuid(90),value:{cfi:'epubcfi(/6/99)',wordsPerMinute:500,readAt:'2026-12-14T00:00:00.000Z'}},uuid(8),[]);
  const journal = appendChange(withProgress,
    {kind:'book',bookId:OTHER_BOOK,value:{title:otherBook.title,author:otherBook.author,filename:otherBook.filename}},uuid(9),[]);
  const observed = {
    [bookKey]:uuid(1),
    [h1Key]:uuid(2),
    [h2Key]:uuid(3),
    [h3Key]:uuid(4),
    [OTHER_BOOK + '/book']:uuid(9),
  };
  storage.seed(BOOK, {
    metadata:localBook,
    state:localState,
    content:{kind:'present',generation:1,byteLength:512},
    removed:false,
  });
  storage.seed(OTHER_BOOK, {
    metadata:otherBook,
    state:otherState,
    content:{kind:'absent',generation:2},
    removed:false,
  });
  storage.revision = 7;
  storage.document = documentFor(journal, observed);
  const expected = storage.expected(BOOK);
  const planned = await repository.planPublication(BOOK, expected);
  if (!planned) throw new Error('Expected a publication plan');
  return {storage,repository,expected,revision:planned.revision,plan:planned.plan};
}
async function metadataOnlyFixture() {
  const storage = new Storage();
  const repository = new PersistentJournalRepository(storage, () => uuid(900));
  const journal = appendChange(
    appendChange(emptyJournal(),
      {kind:'book',bookId:BOOK,value:{title:localBook.title,author:localBook.author,filename:localBook.filename}},uuid(1),[]),
    {kind:'book',bookId:BOOK,value:{title:remoteBook.title,author:remoteBook.author,filename:remoteBook.filename}},uuid(2),[uuid(1)]);
  storage.seed(BOOK, {
    metadata:localBook,
    state:null,
    content:{kind:'absent',generation:0},
    removed:false,
  });
  storage.revision = 3;
  storage.document = documentFor(journal, {[bookKey]:uuid(1)});
  const expected = storage.expected(BOOK);
  const planned = await repository.planPublication(BOOK, expected);
  if (!planned) throw new Error('Expected a publication plan');
  return {storage,repository,expected,revision:planned.revision,plan:planned.plan};
}
describe('persistent local journal',()=>{
  it('plans only a revision-bound explicitly reviewed conflict without persistence',async()=>{
    const {storage,repository}=setup(); const repo=repository();
    const metadata={title:'Title',author:'Author',filename:'a.epub'};
    const live=appendChange(emptyJournal(),{kind:'book',bookId,value:metadata},uuid(199),[]);
    await repo.merge(appendChange(live,{kind:'book',bookId,value:null},uuid(200),[]));
    const document=storage.document, revision=storage.revision;
    const selection={revision,bookId,headIds:[uuid(199),uuid(200)],selectedId:uuid(199)};
    expect(await repo.planBookConflictResolution(selection)).toEqual({
      change:{kind:'book',bookId,value:withBookDefaults(metadata)},parents:selection.headIds,
    });
    expect(await repo.planBookConflictResolution({...selection,revision:revision-1})).toBeNull();
    expect(await repo.planBookConflictResolution({...selection,headIds:[uuid(199)]})).toBeNull();
    storage.stage(state([]));
    expect(await repo.planBookConflictResolution(selection)).toBeNull();
    expect(storage.pending).not.toBeNull();
    expect(storage.document).toBe(document);
    expect(storage.revision).toBe(revision);
    expect(storage.appliedBook).toBeNull();
  });

  it('atomically resolves a reviewed live conflict for an existing observed book',async()=>{
    const {storage,repository}=setup(); const repo=repository();
    const local={id:bookId,title:'Local',author:'Author',filename:'a.epub'};
    storage.pending={sequence:1,kind:'book',bookId,payload:JSON.stringify(local),capturedAt:'2026-12-10'};
    await repo.capture();
    const journal=await repo.load(), original=journal.operations[0];
    const remote={title:'Remote',author:'Author',filename:'a.epub'};
    const fork=appendChange(journal,{kind:'book',bookId,value:remote},uuid(199),[original.id]);
    await repo.merge(appendChange(fork,{kind:'book',bookId,value:null},uuid(200),[original.id]));
    const revision=storage.revision, before=storage.document;
    const selection={revision,bookId,headIds:[uuid(199),uuid(200)],selectedId:uuid(199)};
    expect(await repo.resolveBookConflict({...selection,revision:revision-1},local)).toBeNull();
    expect(await repo.resolveBookConflict({...selection,selectedId:uuid(200)},local)).toBeNull();
    expect(await repo.resolveBookConflict({...selection,headIds:[uuid(199)]},local)).toBeNull();
    expect(await repo.resolveBookConflict(selection,{...local,title:'Uncaptured'})).toBeNull();
    storage.stage(state([]));
    expect(await repo.resolveBookConflict(selection,local)).toBeNull();
    storage.pending=null;
    storage.rejectNext=true;
    expect(await repo.resolveBookConflict(selection,local)).toBeNull();
    expect(storage.document).toBe(before);
    expect(storage.revision).toBe(revision);
    expect(storage.appliedBook).toBeNull();
    storage.rejectNext=false;
    const resolved=await repo.resolveBookConflict(selection,local);
    expect(resolved).toMatchObject({kind:'update',book:{id:bookId,...remote}});
    const current=heads(await repo.load()).get(bookId+'/book')!;
    expect(current).toHaveLength(1);
    expect(current[0]).toMatchObject({value:remote,parents:selection.headIds});
    expect(storage.appliedBook).toEqual({id:bookId,...remote});
    expect(storage.revision).toBe(revision+1);
    expect(await repo.resolveBookConflict(selection,local)).toBeNull();
    storage.pending={sequence:2,kind:'book',bookId,payload:JSON.stringify(storage.appliedBook),capturedAt:'2026-12-10'};
    await repo.capture();
    expect((await repo.load()).operations).toHaveLength(4);
  });

  it('resolves an unobserved remote-only live conflict without marking it downloaded',async()=>{
    const {storage,repository}=setup(); const repo=repository();
    const metadata={title:'Remote',author:'Author',filename:'a.epub'};
    const fork=appendChange(emptyJournal(),{kind:'book',bookId,value:metadata},uuid(199),[]);
    await repo.merge(appendChange(fork,{kind:'book',bookId,value:null},uuid(200),[]));
    const revision=storage.revision, before=storage.document;
    const selection={revision,bookId,headIds:[uuid(199),uuid(200)],selectedId:uuid(199)};
    expect(await repo.resolveRemoteBookConflict({...selection,revision:revision-1})).toBe(false);
    expect(await repo.resolveRemoteBookConflict({...selection,selectedId:uuid(200)})).toBe(false);
    expect(await repo.resolveRemoteBookConflict({...selection,headIds:[uuid(199)]})).toBe(false);
    storage.stage(state([]));
    expect(await repo.resolveRemoteBookConflict(selection)).toBe(false);
    storage.pending=null;
    storage.rejectNext=true;
    expect(await repo.resolveRemoteBookConflict(selection)).toBe(false);
    expect(storage.document).toBe(before);
    expect(storage.revision).toBe(revision);
    storage.rejectNext=false;
    expect(await repo.resolveRemoteBookConflict(selection)).toBe(true);
    expect(storage.appliedBook).toBeNull();
    expect((await repo.listRemoteCatalog())?.entries[0]).toMatchObject({
      status:'live',observedOperation:null,versions:[{metadata:{id:bookId,...metadata}}],
    });
    expect((await repo.planBook(bookId,null))?.projection.kind).toBe('download');
    expect(await repo.resolveRemoteBookConflict(selection)).toBe(false);
  });

  it('requires explicit deletion intent for a remote-only tombstone and preserves observations',async()=>{
    const {storage,repository}=setup(); const repo=repository();
    const metadata={title:'Remote',author:'Author',filename:'a.epub'};
    const fork=appendChange(emptyJournal(),{kind:'book',bookId,value:metadata},uuid(199),[]);
    await repo.merge(appendChange(fork,{kind:'book',bookId,value:null},uuid(200),[]));
    const revision=storage.revision, before=storage.document;
    const selection={revision,bookId,headIds:[uuid(199),uuid(200)],selectedId:uuid(200)};
    const commit=vi.spyOn(storage,'resolveRemoteBookConflict');
    expect(await repo.resolveRemoteBookConflict(selection)).toBe(false);
    expect(await repo.resolveRemoteBookConflict({...selection,selectedId:uuid(199)},'deletion')).toBe(false);
    expect(await repo.resolveRemoteBookConflict({...selection,revision:revision-1},'deletion')).toBe(false);
    expect(await repo.resolveRemoteBookConflict({...selection,headIds:[uuid(200)]},'deletion')).toBe(false);
    storage.stage(state([]));
    expect(await repo.resolveRemoteBookConflict(selection,'deletion')).toBe(false);
    storage.pending=null;
    expect(commit).not.toHaveBeenCalled();
    storage.rejectNext=true;
    expect(await repo.resolveRemoteBookConflict(selection,'deletion')).toBe(false);
    expect(storage.document).toBe(before);
    storage.rejectNext=false;
    expect(await repo.resolveRemoteBookConflict(selection,'deletion')).toBe(true);
    expect(commit).toHaveBeenLastCalledWith(revision,expect.any(String),bookId,expect.any(String),uuid(200),'deletion');
    expect((await repo.listRemoteCatalog())?.entries[0]).toMatchObject({
      status:'tombstone',observedOperation:null,versions:[{metadata:null}],
    });
    expect(storage.appliedBook).toBeNull();
    expect((await repo.planBook(bookId,null))?.projection).toEqual({kind:'deferred',reason:'tombstone'});
    expect(await repo.resolveRemoteBookConflict(selection,'deletion')).toBe(false);
  });

  it('does not resolve a previously observed book through the remote-only path',async()=>{
    const {storage,repository}=setup(); const repo=repository();
    const local={id:bookId,title:'Local',author:'Author',filename:'a.epub'};
    storage.pending={sequence:1,kind:'book',bookId,payload:JSON.stringify(local),capturedAt:'2026-12-10'};
    await repo.capture();
    const journal=await repo.load(), original=journal.operations[0];
    const fork=appendChange(journal,{kind:'book',bookId,value:{title:'Remote',author:'Author',filename:'a.epub'}},uuid(199),[original.id]);
    await repo.merge(appendChange(fork,{kind:'book',bookId,value:null},uuid(200),[original.id]));
    const before=storage.document, revision=storage.revision;
    expect(await repo.resolveRemoteBookConflict({revision,bookId,headIds:[uuid(199),uuid(200)],selectedId:uuid(199)})).toBe(false);
    expect(storage.document).toBe(before);
    expect(storage.revision).toBe(revision);
  });

  it('lists the merged remote catalog without writing observations or reading publications',async()=>{
    const {storage,repository}=setup(); const repo=repository();
    const local={id:bookId,title:'Local',author:'Author',filename:'a.epub'};
    storage.pending={sequence:1,kind:'book',bookId,payload:JSON.stringify(local),capturedAt:'2026-12-08T10:00:00Z'};
    await repo.capture();
    const observed=(await repo.load()).operations[0].id;
    const remoteId='b'.repeat(64), deletedId='c'.repeat(64), conflictId='d'.repeat(64);
    const metadata={title:'Remote',author:'Author',filename:'b.epub'};
    let journal=appendChange(await repo.load(),{kind:'book',bookId:remoteId,value:metadata},uuid(199),[]);
    journal=appendChange(journal,{kind:'book',bookId:deletedId,value:null},uuid(200),[]);
    journal=appendChange(journal,{kind:'book',bookId:conflictId,value:metadata},uuid(201),[]);
    journal=appendChange(journal,{kind:'book',bookId:conflictId,value:null},uuid(202),[]);
    journal=appendChange(journal,{kind:'highlight',bookId:remoteId,highlightId,value:highlight},uuid(203),[]);
    journal=appendChange(journal,{kind:'book',bookId,value:{...metadata,title:'Updated'}},uuid(204),[observed]);
    await repo.merge(journal);
    const before=storage.document, revision=storage.revision;
    const result=await repo.listRemoteCatalog();
    const facts={published:null,series:null,seriesIndex:null};
    expect(result).toEqual({revision,entries:[
      {bookId,status:'live',observedOperation:observed,versions:[{operationId:uuid(204),metadata:{id:bookId,...metadata,title:'Updated'},facts}]},
      {bookId:remoteId,status:'live',observedOperation:null,versions:[{operationId:uuid(199),metadata:{id:remoteId,...metadata},facts}]},
      {bookId:deletedId,status:'tombstone',observedOperation:null,versions:[{operationId:uuid(200),metadata:null}]},
      {bookId:conflictId,status:'conflict',observedOperation:null,versions:[
        {operationId:uuid(201),metadata:{id:conflictId,...metadata},facts},
        {operationId:uuid(202),metadata:null},
      ]},
    ]});
    expect(storage.document).toBe(before);
    expect(storage.revision).toBe(revision);
    expect(storage.appliedBook).toBeNull();
    storage.stage(state([]));
    expect(await repo.listRemoteCatalog()).toBeNull();
    expect(storage.document).toBe(before);
    expect(storage.pending).not.toBeNull();
  });
  it('returns an empty read-only catalog when no journal exists',async()=>{
    const {storage,repository}=setup();
    expect(await repository().listRemoteCatalog()).toEqual({revision:0,entries:[]});
    expect(storage.document).toBeNull();
    expect(storage.revision).toBe(0);
  });

  it('captures real state snapshots, resumes after restart and avoids duplicate edits',async()=>{
    const {storage,repository}=setup();
    storage.stage(state());
    expect(await repository().capture()).toEqual({captured:1,pending:false});
    expect((await repository().load()).operations).toHaveLength(2);
    storage.stage(state());
    await repository().capture();
    expect((await repository().load()).operations).toHaveLength(2);
    storage.stage(state([]));
    await repository().capture();
    expect(heads(await repository().load()).get(bookId+'/highlight/'+highlightId)?.[0].value).toBeNull();
  });
  it('captures an adopted position under this device without touching the source head',async()=>{
    const {storage,repository}=setup(); const repo=repository();
    storage.stage(state([])); await repo.capture();
    const local=await repo.load();
    const own=local.operations.find(op=>op.kind==='progress');
    if (own?.kind!=='progress') throw new Error('Missing local progress');
    const sourceDevice=uuid(300), adopted='epubcfi(/6/4)';
    const remote:Change={kind:'progress',bookId,deviceId:sourceDevice,
      value:{cfi:adopted,wordsPerMinute:200,readAt:'2026-12-07T10:00:00Z'}};
    await repo.merge(appendChange(local,remote,uuid(200),[]));
    // Adoption writes only the locator; the next ordinary capture stages that state.
    storage.stage({...state([]),cfi:adopted});
    expect(await repo.capture()).toEqual({captured:1,pending:false});
    const current=heads(await repo.load());
    expect(current.get(bookId+'/progress/'+own.deviceId)).toEqual([
      expect.objectContaining({parents:[own.id],deviceId:own.deviceId,value:expect.objectContaining({cfi:adopted})}),
    ]);
    expect(current.get(bookId+'/progress/'+sourceDevice)?.map(op=>op.id)).toEqual([uuid(200)]);
  });
  it('does not silently supersede a remote edit not observed by the reader',async()=>{
    const {storage,repository}=setup(); storage.stage(state()); const repo=repository();
    await repo.capture();
    const local=await repo.load();
    const previous=local.operations.find(op=>op.kind==='highlight')!;
    const remote:Change={kind:'highlight',bookId,highlightId,value:{...highlight,note:'Remote'}};
    await repo.merge(appendChange(local,remote,uuid(200),[previous.id]));
    storage.stage(state([{...highlight,note:'Local'}]));
    await repo.capture();
    expect(heads(await repo.load()).get(bookId+'/highlight/'+highlightId)).toHaveLength(2);
  });
  it('retries local contention without dropping staged data',async()=>{
    const {storage,repository}=setup(); storage.stage(state()); storage.rejectNext=true;
    await repository().capture();
    expect(storage.pending).toBeNull();
    expect((await repository().load()).operations).toHaveLength(2);
  });
  it('preserves pending data if validation fails',async()=>{
    const {storage,repository}=setup();
    storage.stage({...state(),highlights:[highlight,highlight]});
    await expect(repository().capture()).rejects.toThrow('Duplicate');
    expect(storage.pending).not.toBeNull();
    expect((await repository().load()).operations).toHaveLength(0);
  });
  it('stops between a per-snapshot read and its commit when cancelled',async()=>{
    const {storage,repository}=setup();
    storage.stage(state());
    const sentinel=new Error('foreground cancelled');
    let calls=0;
    // The second checkpoint is the one issued after the read and before the commit.
    const control:CycleControl={checkpoint:()=>{ if(++calls>=2) throw sentinel; }};
    await expect(repository().capture(128,control)).rejects.toBe(sentinel);
    expect(calls).toBe(2);
    // Nothing was acknowledged: the staged snapshot stays durable and no journal op was written.
    expect(storage.pending).not.toBeNull();
    expect((await repository().load()).operations).toHaveLength(0);
  });
  it('captures catalog metadata without publication bytes',async()=>{
    const {storage,repository}=setup();
    storage.pending={sequence:1,kind:'book',bookId,payload:JSON.stringify({id:bookId,title:'Title',author:'Author',filename:'a.epub'}),capturedAt:'2026-12-08T10:00:00Z'};
    await repository().capture();
    expect((await repository().load()).operations[0]).toMatchObject({kind:'book',bookId,value:{title:'Title',author:'Author',filename:'a.epub'}});
  });
  it('re-derives authors when a captured author edit differs from the observed one',async()=>{
    const {storage,repository}=setup(); const repo=repository();
    const stage=(sequence:number,title:string,author:string)=>{
      storage.pending={sequence,kind:'book',bookId,payload:JSON.stringify({id:bookId,title,author,filename:'a.epub'}),capturedAt:'2026-12-08T10:00:00Z'};
    };
    stage(1,'Title','Author'); await repo.capture();
    stage(2,'New Title','Author'); await repo.capture();
    const titleEdit=(await repo.load()).operations.filter(op=>op.kind==='book');
    expect(titleEdit).toHaveLength(2);
    // A title edit keeps the previous sort key.
    expect(titleEdit.find(op=>(op.value as {title:string}).title==='New Title')?.value).toMatchObject({titleSort:'Title'});
    stage(3,'New Title','New Author'); await repo.capture();
    const books=(await repo.load()).operations.filter(op=>op.kind==='book');
    expect(books).toHaveLength(3);
    expect(books.find(op=>(op.value as {author:string}).author==='New Author')?.value)
      .toMatchObject({authors:[{name:'New Author',sort:'New Author'}]});
    stage(4,'New Title','New Author'); await repo.capture();
    expect((await repo.load()).operations.filter(op=>op.kind==='book')).toHaveLength(3);
  });
  describe('capture of an overlap merge',()=>{
    const hl=(n:number,over:Partial<Highlight>={}):Highlight=>({...highlight,id:uuid(n),offset:n,text:'Quote '+n,note:'Note '+n,...over});
    const highlightOps=(ops:{kind:string}[])=>ops.filter(op=>op.kind==='highlight') as {kind:'highlight';highlightId:string;value:Highlight|null}[];
    async function captured(initial:Highlight[]) {
      const {storage,repository}=setup(); const repo=repository();
      storage.stage(state(initial)); await repo.capture();
      return {storage,repo,before:(await repo.load()).operations.length};
    }
    it('publishes one edit for the survivor and one tombstone per observed absorbed highlight',async()=>{
      const [a,b,c,keep]=[hl(1),hl(2),hl(3),hl(4)];
      const {storage,repo,before}=await captured([a,b,c,keep]);
      const survivor:Highlight={...a,cfi:'epubcfi(/6/8!/4/2,/1:0,/1:9)',text:'Merged quote',offset:42,note:'Merged note'};
      storage.stage(state([survivor,keep])); await repo.capture();
      const added=highlightOps((await repo.load()).operations.slice(before));
      expect(added).toHaveLength(3);
      expect(added.filter(op=>op.highlightId===a.id).map(op=>op.value)).toEqual([survivor]);
      expect(added.filter(op=>op.highlightId===b.id).map(op=>op.value)).toEqual([null]);
      expect(added.filter(op=>op.highlightId===c.id).map(op=>op.value)).toEqual([null]);
      expect(added.some(op=>op.highlightId===keep.id)).toBe(false);
    });
    it('does not tombstone an absorbed highlight this device never observed',async()=>{
      const [a,keep]=[hl(1),hl(4)];
      const {storage,repo,before}=await captured([a,keep]);
      storage.stage(state([{...a,note:'Merged'},keep])); await repo.capture();
      const added=highlightOps((await repo.load()).operations.slice(before));
      expect(added.map(op=>[op.highlightId,op.value===null])).toEqual([[a.id,false]]);
    });
    it('adds no operation for the unchanged pre-merge state',async()=>{
      const initial=[hl(1),hl(2),hl(3)];
      const {storage,repo,before}=await captured(initial);
      storage.stage(state(initial)); await repo.capture();
      expect((await repo.load()).operations).toHaveLength(before);
    });
    it('keeps a survivor at the field limits valid for the journal',async()=>{
      const big=hl(1,{note:'n'.repeat(200000),text:'t'.repeat(200000),cfi:'c'.repeat(8192)});
      const journal=appendChange(emptyJournal(),{kind:'highlight',bookId,highlightId:big.id,value:big},uuid(300),[]);
      const decoded=decodeJournal(encodeJournal(journal));
      expect(decoded.operations[0]).toMatchObject({kind:'highlight',value:big});
      expect(()=>appendChange(emptyJournal(),{kind:'highlight',bookId,highlightId:big.id,value:{...big,cfi:'c'.repeat(8193)}},uuid(301),[])).toThrow('Invalid sync operation');
    });
  });
  it('does not consume remote-only highlights as local deletions',async()=>{
    const {storage,repository}=setup();
    const repo=repository();
    await repo.merge(appendChange(emptyJournal(),{kind:'highlight',bookId,highlightId,value:highlight},uuid(200),[]));
    storage.stage(state([])); await repo.capture();
    expect(heads(await repo.load()).get(bookId+'/highlight/'+highlightId)?.[0].value).toEqual(highlight);
  });
  it('only acknowledges a projected highlight after the atomic storage commit',async()=>{
    const {storage,repository}=setup(); const repo=repository();
    const book=appendChange(emptyJournal(),{kind:'book',bookId,value:{title:'Title',author:'Author',filename:'a.epub'}},uuid(199),[]);
    await repo.merge(appendChange(book,{kind:'highlight',bookId,highlightId,value:highlight},uuid(200),[]));
    const before=storage.document, revision=storage.revision;
    storage.rejectNext=true;
    expect(await repo.applyHighlights(state([]))).toBeNull();
    expect(storage.document).toBe(before);
    expect(storage.revision).toBe(revision);
    expect(storage.applied).toBeNull();
    storage.rejectNext=false;
    expect((await repo.applyHighlights(state([])))?.state.highlights).toEqual([highlight]);
    expect(storage.applied?.highlights).toEqual([highlight]);
    expect(storage.revision).toBe(revision+1);
    // Subsequent ordinary capture must not create another highlight operation.
    storage.stage(state()); await repo.capture();
    expect((await repo.load()).operations.filter(op=>op.kind==='highlight')).toHaveLength(1);
    expect(heads(await repo.load()).get(bookId+'/highlight/'+highlightId)?.[0].id).toBe(uuid(200));
  });
  it('projects a missing reader row with default local progress and an explicit absence guard',async()=>{
    const {storage,repository}=setup(); const repo=repository();
    const book=appendChange(emptyJournal(),{kind:'book',bookId,value:{title:'Title',author:'Author',filename:'a.epub'}},uuid(199),[]);
    await repo.merge(appendChange(book,{kind:'highlight',bookId,highlightId,value:highlight},uuid(200),[]));
    const before=storage.document;
    storage.rejectNext=true;
    expect(await repo.applyHighlightsForMissingState(bookId)).toBeNull();
    expect(storage.document).toBe(before);
    storage.rejectNext=false;
    const projected=await repo.applyHighlightsForMissingState(bookId);
    expect(projected?.state).toEqual({id:bookId,cfi:null,highlights:[highlight],wordsPerMinute:225});
    expect(storage.expectedState).toBeNull();
    expect(storage.applied).toEqual(projected?.state);
    await expect(repo.applyHighlightsForMissingState('invalid')).rejects.toThrow('fingerprint');
  });
  it('defers application without writing observed versions while local edits are pending',async()=>{
    const {storage,repository}=setup(); const repo=repository();
    const book=appendChange(emptyJournal(),{kind:'book',bookId,value:{title:'Title',author:'Author',filename:'a.epub'}},uuid(199),[]);
    await repo.merge(appendChange(book,{kind:'highlight',bookId,highlightId,value:highlight},uuid(200),[]));
    const before=storage.document;
    storage.stage(state([]));
    expect(await repo.applyHighlights(state([]))).toBeNull();
    expect(storage.document).toBe(before);
    expect(storage.applied).toBeNull();
    expect(storage.pending).not.toBeNull();
  });
  it('plans remote highlights without acknowledging them and defers while local snapshots are pending',async()=>{
    const {storage,repository}=setup();
    const repo=repository();
    const book=appendChange(emptyJournal(),{kind:'book',bookId,value:{title:'Title',author:'Author',filename:'a.epub'}},uuid(199),[]);
    await repo.merge(appendChange(book,{kind:'highlight',bookId,highlightId,value:highlight},uuid(200),[]));
    const document=storage.document, revision=storage.revision;
    const plan=await repo.planHighlights(state([]));
    expect(plan?.revision).toBe(revision);
    expect(plan?.projection.state.highlights).toEqual([highlight]);
    expect(storage.document).toBe(document);
    expect(storage.revision).toBe(revision);
    storage.stage(state([]));
    expect(await repo.planHighlights(state([]))).toBeNull();
    expect(storage.pending).not.toBeNull();
  });
  it('acknowledges existing book metadata only after a guarded storage update',async()=>{
    const {storage,repository}=setup(); const repo=repository();
    const local={id:bookId,title:'Title',author:'Author',filename:'a.epub'};
    storage.pending={sequence:1,kind:'book',bookId,payload:JSON.stringify(local),capturedAt:'2026-12-08T10:00:00Z'};
    await repo.capture();
    const journal=await repo.load();
    await repo.merge(appendChange(journal,{kind:'book',bookId,value:{title:'Remote',author:'Author',filename:'a.epub'}},uuid(199),[journal.operations[0].id]));
    const before=storage.document, revision=storage.revision;
    expect(await repo.applyBookMetadata({...local,title:'Diverged'})).toEqual({kind:'deferred',reason:'local-divergence'});
    storage.stage(state([]));
    expect(await repo.applyBookMetadata(local)).toBeNull();
    storage.pending=null;
    storage.rejectNext=true;
    expect(await repo.applyBookMetadata(local)).toBeNull();
    expect(storage.document).toBe(before);
    expect(storage.revision).toBe(revision);
    storage.rejectNext=false;
    const updated={...local,title:'Remote'};
    expect(await repo.applyBookMetadata(local)).toEqual({kind:'update',book:updated,observedOperation:uuid(199)});
    expect(storage.appliedBook).toEqual(updated);
    expect(await repo.applyBookMetadata(updated)).toEqual({kind:'unchanged'});
    expect(storage.revision).toBe(revision+1);
    storage.pending={sequence:2,kind:'book',bookId,payload:JSON.stringify(updated),capturedAt:'2026-12-08T10:01:00Z'};
    await repo.capture();
    expect((await repo.load()).operations).toHaveLength(2);
  });
  it('downloads only an explicit unobserved book, verifies bytes, and never acknowledges rejected inserts',async()=>{
    const {storage,repository}=setup(); const repo=repository();
    const bytes=new Uint8Array(zipSync({
      mimetype:[strToU8('application/epub+zip'),{level:0}],
      'META-INF/container.xml':strToU8('<container/>'),
    })).buffer;
    const id=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
    const metadata={title:'Title',author:'Author',filename:'a.epub'};
    await repo.merge(appendChange(emptyJournal(),{kind:'book',bookId:id,value:metadata},uuid(199),[]));
    const before=storage.document, revision=storage.revision;
    const read=vi.fn(async (_id:string):Promise<ArrayBuffer|null>=>bytes);
    expect(await repo.downloadBook(id,read,{bookId:id,revision:revision-1,operationId:uuid(199)})).toBeNull();
    expect(await repo.downloadBook(id,read,{bookId:id,revision,operationId:uuid(198)})).toBeNull();
    expect(await repo.downloadBook(id,read,{bookId,revision,operationId:uuid(199)})).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(storage.document).toBe(before);
    expect(storage.revision).toBe(revision);
    storage.stage(state([]));
    expect(await repo.downloadBook(id,read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
    storage.pending=null;
    read.mockResolvedValueOnce(null);
    await expect(repo.downloadBook(id,read)).rejects.toThrow('missing');
    read.mockResolvedValueOnce(new Uint8Array([0]).buffer);
    await expect(repo.downloadBook(id,read)).rejects.toThrow('fingerprint mismatch');
    storage.rejectNext=true;
    expect(await repo.downloadBook(id,read)).toBeNull();
    expect(storage.document).toBe(before);
    expect(storage.revision).toBe(revision);
    storage.rejectNext=false;
    expect(await repo.downloadBook(id,read,{bookId:id,revision,operationId:uuid(199)})).toEqual({kind:'download',book:{id,...metadata},observedOperation:uuid(199)});
    expect(storage.appliedBook).toEqual({id,...metadata});
    expect(storage.revision).toBe(revision+1);
    read.mockClear();
    expect(await repo.downloadBook(id,read)).toEqual({kind:'deferred',reason:'previously-observed-absence'});
    expect(read).not.toHaveBeenCalled();
  });
  it('plans selected book materialization without writes and defers pending local snapshots',async()=>{
    const {storage,repository}=setup(); const repo=repository();
    const metadata={title:'Title',author:'Author',filename:'a.epub'};
    await repo.merge(appendChange(emptyJournal(),{kind:'book',bookId,value:metadata},uuid(199),[]));
    const document=storage.document, revision=storage.revision;
    expect(await repo.planBook(bookId,null)).toEqual({revision,projection:{
      kind:'download',book:{id:bookId,...metadata},observedOperation:uuid(199),
    }});
    expect(storage.document).toBe(document);
    expect(storage.revision).toBe(revision);
    storage.stage(state([]));
    expect(await repo.planBook(bookId,null)).toBeNull();
    expect(storage.pending).not.toBeNull();
  });
});

describe('combined publication persistence', () => {
  it('commits metadata, every planned annotation and observations in one guarded publication', async () => {
    const { storage, repository, expected, revision, plan } = await combinedFixture();
    const before = storage.snapshot();
    expect(plan.result).toEqual({
      bookId: BOOK,
      outcome: { kind:'applied', revision: revision + 1 },
      entities: [
        { entityKey:bookKey, outcome:{ kind:'applied', revision:revision + 1 } },
        { entityKey:h1Key, outcome:{ kind:'applied', revision:revision + 1 } },
        { entityKey:h2Key, outcome:{ kind:'applied', revision:revision + 1 } },
        { entityKey:h3Key, outcome:{ kind:'unchanged', revision:revision + 1 } },
      ],
    });
    expect(plan.observedUpdates).toEqual({
      [bookKey]:uuid(5),
      [h1Key]:uuid(6),
      [h2Key]:uuid(7),
    });
    const result = await repository.applyPublication({bookId:BOOK,revision,expected},plan);
    expect(result).toEqual(plan.result);
    expect(storage.revision).toBe(revision + 1);
    const row = storage.row(BOOK);
    expect(row?.metadata).toEqual(remoteBook);
    expect(row?.state).toEqual(plan.nextState);
    expect(row?.state?.highlights).toEqual([editedOne,originalThree]);
    expect(row?.state?.cfi).toBe('epubcfi(/6/4)');
    expect(row?.state?.wordsPerMinute).toBe(280);
    expect(row?.content).toEqual({kind:'present',generation:1,byteLength:512});
    expect(row?.removed).toBe(false);
    const after = storage.snapshot();
    expect(after.rows[OTHER_BOOK]).toEqual(before.rows[OTHER_BOOK]);
    expect(after.observed).toEqual({
      ...before.observed,
      [bookKey]:uuid(5),
      [h1Key]:uuid(6),
      [h2Key]:uuid(7),
    });
    expect(after.observed?.[h3Key]).toBe(uuid(4));
    expect(after.observed?.[progressKey]).toBeUndefined();
    expect(after.outbox).toEqual([]);
    expect(after.revision).toBe(revision + 1);
    const oldDocument = parseDocument(before.document), nextDocument = parseDocument(after.document);
    expect(nextDocument.version).toBe(1);
    expect(nextDocument.deviceId).toBe(oldDocument.deviceId);
    expect(nextDocument.journal).toEqual(oldDocument.journal);
  });

  it('suppresses only its own (kind, bookId) echoes during the combined commit', async () => {
    const { storage, repository, expected, revision, plan } = await combinedFixture();
    const unrelated: PendingSnapshot[] = [
      { sequence:900, kind:'book', bookId:OTHER_BOOK, payload:'{}', capturedAt:'2026-12-14T00:00:00.000Z' },
      { sequence:901, kind:'state', bookId:OTHER_BOOK, payload:'{}', capturedAt:'2026-12-14T00:00:00.000Z' },
    ];
    const owned: PendingSnapshot = {
      sequence:902, kind:'state', bookId:BOOK, payload:'{}', capturedAt:'2026-12-14T00:00:00.000Z',
    };
    storage.injectedEchoes = [...unrelated, owned];
    const before = storage.snapshot();
    const result = await repository.applyPublication({bookId:BOOK,revision,expected}, plan);
    expect(result?.outcome).toEqual({kind:'applied',revision:revision + 1});
    const after = storage.snapshot();
    expect(after.sequence).toBe(before.sequence + 2);
    expect(after.outbox).toEqual(unrelated);
    expect(after.outbox.every(entry => entry.bookId === OTHER_BOOK)).toBe(true);
  });

  it('compares canonical expected rows semantically regardless of field or highlight order', async () => {
    const { storage, repository, revision, plan } = await combinedFixture();
    const reorderedExpected: Expected = {
      removed: false,
      content: { byteLength:512, generation:1, kind:'present' },
      state: {
        wordsPerMinute:280,
        highlights: [originalThree,originalTwo,originalOne].map(item => ({
          createdAt:item.createdAt,
          note:item.note,
          text:item.text,
          offset:item.offset,
          chapter:item.chapter,
          section:item.section,
          cfi:item.cfi,
          id:item.id,
        })),
        cfi:'epubcfi(/6/4)',
        id:BOOK,
      },
      metadata: { filename:'a.epub', author:'Author', id:BOOK, title:'Local Title' },
    };
    const result = await repository.applyPublication({bookId:BOOK,revision,expected:reorderedExpected},plan);
    expect(result).toEqual(plan.result);
    expect(storage.row(BOOK)?.metadata).toEqual(remoteBook);
  });

  it('distinguishes absent reading state from a default state in expected rows', async () => {
    const { storage, repository, expected, revision, plan } = await metadataOnlyFixture();
    expect(expected.state).toBeNull();
    let before = storage.snapshot();
    const rejectedDefault = await repository.applyPublication(
      {bookId:BOOK,revision,expected:{...expected,state:emptyState(BOOK)}},
      plan,
    );
    expect(rejectedDefault).toEqual(deferredResult(plan,'local-divergence'));
    expect(JSON.stringify(storage.snapshot())).toBe(JSON.stringify(before));
    storage.updateRow(BOOK, { state:emptyState(BOOK) });
    before = storage.snapshot();
    const rejectedAbsent = await repository.applyPublication({bookId:BOOK,revision,expected},plan);
    expect(rejectedAbsent).toEqual(deferredResult(plan,'local-divergence'));
    expect(JSON.stringify(storage.snapshot())).toBe(JSON.stringify(before));
    storage.updateRow(BOOK, { state:null });
    const applied = await repository.applyPublication({bookId:BOOK,revision,expected},plan);
    expect(applied).toEqual(plan.result);
    expect(storage.row(BOOK)?.state).toBeNull();
  });

  it('rejects a stale-revision plan without writing and requires a fresh read and plan', async () => {
    const { storage, repository, expected, revision, plan } = await combinedFixture();
    storage.revision = revision + 1;
    const before = storage.snapshot();
    const spy = vi.spyOn(storage,'applyPublication');
    const stale = await repository.applyPublication({bookId:BOOK,revision,expected},plan);
    expect(stale).toEqual(deferredResult(plan,'stale-revision'));
    expect(spy).not.toHaveBeenCalled();
    expect(JSON.stringify(storage.snapshot())).toBe(JSON.stringify(before));
    const fresh = await repository.planPublication(BOOK, storage.expected(BOOK));
    if (!fresh) throw new Error('Expected a fresh plan');
    expect(fresh.revision).toBe(revision + 1);
    expect(fresh.plan.result.outcome).toEqual({kind:'applied',revision:revision + 2});
    expect(await repository.applyPublication({bookId:BOOK,revision,expected},plan))
      .toEqual(deferredResult(plan,'stale-revision'));
    expect(JSON.stringify(storage.snapshot())).toBe(JSON.stringify(before));
    const applied = await repository.applyPublication({bookId:BOOK,revision:revision + 1,expected},fresh.plan);
    expect(applied).toEqual(fresh.plan.result);
    expect(storage.revision).toBe(revision + 2);
  });

  it('rejects a changed canonical row without partial application and requires a fresh read', async () => {
    const mutations: [string, (storage: Storage) => void][] = [
      ['metadata', storage => storage.updateRow(BOOK,{metadata:{...localBook,title:'Local Edit'}})],
      ['reading state', storage => storage.updateRow(BOOK,{state:{...localState,wordsPerMinute:281}})],
      ['content', storage => storage.updateRow(BOOK,{content:{kind:'present',generation:2,byteLength:512}})],
      ['removed', storage => storage.updateRow(BOOK,{removed:true})],
    ];
    for (const [name, mutate] of mutations) {
      const { storage, repository, expected, revision, plan } = await combinedFixture();
      mutate(storage);
      const before = storage.snapshot();
      const spy = vi.spyOn(storage,'applyPublication');
      const result = await repository.applyPublication({bookId:BOOK,revision,expected},plan);
      expect(result, name).toEqual(deferredResult(plan,'local-divergence'));
      expect(spy, name).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(storage.snapshot()), name).toBe(JSON.stringify(before));
    }
  });

  it('defers pending capture without writing and recovers only through a fresh read and plan', async () => {
    const { storage, repository, expected, revision, plan } = await combinedFixture();
    storage.pending = {
      sequence:77,
      kind:'state',
      bookId:BOOK,
      payload:JSON.stringify(emptyState(BOOK)),
      capturedAt:'2026-12-14T00:00:00.000Z',
    };
    const before = storage.snapshot();
    const spy = vi.spyOn(storage,'applyPublication');
    const result = await repository.applyPublication({bookId:BOOK,revision,expected},plan);
    expect(result).toEqual(deferredResult(plan,'pending-capture'));
    expect(spy).not.toHaveBeenCalled();
    expect(JSON.stringify(storage.snapshot())).toBe(JSON.stringify(before));
    expect(await repository.planPublication(BOOK, expected)).toBeNull();
    storage.pending = null;
    const fresh = await repository.planPublication(BOOK, storage.expected(BOOK));
    if (!fresh) throw new Error('Expected a fresh plan');
    expect(fresh.revision).toBe(revision);
    expect(fresh.plan.result).toEqual(plan.result);
    expect(await repository.applyPublication({bookId:BOOK,revision,expected},fresh.plan))
      .toEqual(plan.result);
  });

  it('leaves the complete snapshot identical after storage failure or contention without retry', async () => {
    {
      const { storage, repository, expected, revision, plan } = await combinedFixture();
      storage.failNext = true;
      const before = storage.snapshot();
      const spy = vi.spyOn(storage,'applyPublication');
      await expect(repository.applyPublication({bookId:BOOK,revision,expected},plan))
        .rejects.toThrow('storage failure');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(storage.snapshot())).toBe(JSON.stringify(before));
    }
    {
      const { storage, repository, expected, revision, plan } = await combinedFixture();
      storage.contentionNext = true;
      const before = storage.snapshot();
      const spy = vi.spyOn(storage,'applyPublication');
      const result = await repository.applyPublication({bookId:BOOK,revision,expected},plan);
      expect(result).toEqual(deferredResult(plan,'contention'));
      expect(spy).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(storage.snapshot())).toBe(JSON.stringify(before));
    }
  });

  it('returns a blocked plan without touching storage or retrying', async () => {
    const { storage, repository, expected, revision } = await combinedFixture();
    const divergentExpected: Expected = {
      ...expected,
      state: expected.state === null ? null : {
        ...expected.state,
        highlights: expected.state.highlights.map(item =>
          item.id === H1 ? {...item,note:'Local divergence'} : item),
      },
    };
    const planned = await repository.planPublication(BOOK, divergentExpected);
    if (!planned) throw new Error('Expected a blocked plan');
    expect(planned.plan.projection).toBeNull();
    expect(planned.plan.result.outcome).toEqual({kind:'deferred',reason:'local-divergence'});
    const before = storage.snapshot();
    const spy = vi.spyOn(storage,'applyPublication');
    const result = await repository.applyPublication(
      {bookId:BOOK,revision:planned.revision,expected:divergentExpected},
      planned.plan,
    );
    expect(result).toEqual(planned.plan.result);
    expect(spy).not.toHaveBeenCalled();
    expect(JSON.stringify(storage.snapshot())).toBe(JSON.stringify(before));
  });
});

describe('highlight clear', () => {
  const device = uuid(999);
  const note = (id: string, text: string): Highlight => ({...highlight,id,note:text});
  const local = note(uuid(100),'Original'), shared = note(uuid(101),''), remote = note(uuid(102),'Remote note'),
    unsynced = note(uuid(103),'');
  const keyOf = (id: string, book = bookId) => book + '/highlight/' + id;
  const change = (id: string, value: Highlight | null, book = bookId): Change =>
    ({kind:'highlight',bookId:book,highlightId:id,value});
  const other = 'b'.repeat(64);
  /** local: one live head; shared: a live head beside a tombstone; remote: known only to the
   * journal; uuid(104): deleted everywhere; one highlight of another book. */
  function journal(): Journal {
    let next = appendChange(emptyJournal(),change(local.id,local),uuid(201),[]);
    next = appendChange(next,change(shared.id,shared),uuid(202),[]);
    next = appendChange(next,change(shared.id,null),uuid(203),[]);
    next = appendChange(next,change(remote.id,remote),uuid(204),[]);
    next = appendChange(next,change(uuid(104),null),uuid(205),[]);
    return appendChange(next,change(local.id,local,other),uuid(206),[]);
  }
  const observed = {[keyOf(local.id)]:uuid(201),[keyOf(local.id,other)]:uuid(206)};
  const current = state([local,shared,unsynced]);
  function seeded(seed: Journal = journal(), seen: Record<string,string> = observed) {
    const context = setup();
    context.storage.document = documentFor(seed,seen,device);
    return {...context, repo:context.repository()};
  }

  it('counts the union of local and live journal highlights once and tombstones every live key', async () => {
    const {storage,repo} = seeded();
    const commit = vi.spyOn(storage,'commit');
    const plan = (await repo.planHighlightClear(bookId,current))!;
    expect(plan).toMatchObject({bookId,highlights:4,notes:2,revision:0,expected:current});
    expect(commit).not.toHaveBeenCalled();
    const document = parseDocument(plan.document);
    const added = document.journal.operations.filter(op => plan.tombstones.includes(op.id));
    expect(added).toHaveLength(3);
    expect(document.journal.operations).toHaveLength(journal().operations.length + 3);
    const parents = Object.fromEntries(added.map(op => [entityKey(op),op.parents]));
    expect(parents).toEqual({[keyOf(local.id)]:[uuid(201)],[keyOf(shared.id)]:[uuid(202),uuid(203)],[keyOf(remote.id)]:[uuid(204)]});
    expect(added.every(op => op.value === null && op.kind === 'highlight')).toBe(true);
    expect(document.observed).toEqual({...observed,...Object.fromEntries(added.map(op => [entityKey(op),op.id]))});
    expect(document.deviceId).toBe(device);
  });

  it('counts a note from any live head when the local version has none', async () => {
    const {repo} = seeded();
    expect(await repo.planHighlightClear(bookId,state([{...local,note:''}]))).toMatchObject({highlights:3,notes:2});
  });

  it('plans journal-only highlights without a local state', async () => {
    const {repo} = seeded();
    expect(await repo.planHighlightClear(bookId,null)).toMatchObject({highlights:3,notes:2,expected:null});
  });

  it('counts never-captured local highlights without a tombstone', async () => {
    const {repo} = seeded(emptyJournal(),{});
    expect(await repo.planHighlightClear(bookId,current)).toMatchObject({highlights:3,notes:1,tombstones:[]});
  });

  it('returns null when nothing is known', async () => {
    const {repo} = seeded(appendChange(emptyJournal(),change(uuid(104),null),uuid(205),[]),{});
    expect(await repo.planHighlightClear(bookId,null)).toBeNull();
    expect(await repo.planHighlightClear(bookId,state([]))).toBeNull();
  });

  it('rewrites an absent or v1 journal as v2 before planning', async () => {
    const absent = setup();
    expect(await absent.repository().planHighlightClear(bookId,current)).toMatchObject({highlights:3,revision:1});
    expect(JSON.parse(absent.storage.document!).journal.version).toBe(2);
    const old = setup();
    old.storage.document = JSON.stringify({version:1,deviceId:device,journal:{version:1,operations:[]},observed:{}});
    expect(await old.repository().planHighlightClear(bookId,current)).toMatchObject({revision:1});
    expect(JSON.parse(old.storage.document!).journal.version).toBe(2);
  });

  it('refuses a state of another book', async () => {
    const {repo} = seeded();
    await expect(repo.planHighlightClear(other,current)).rejects.toThrow('identity');
  });

  it('matches the wire fixture the native command is tested against', async () => {
    const {storage,repo} = seeded();
    const fixture = JSON.parse(readFileSync('src-tauri/src/highlight_clear_fixture.json','utf8'));
    const clearHighlights = vi.fn<NonNullable<SyncStorage['clearHighlights']>>(async () => ({outcome:'applied',revision:1}));
    (storage as SyncStorage).clearHighlights = clearHighlights;
    const plan = (await repo.planHighlightClear(bookId,current))!;
    expect(await repo.clearHighlights(plan,uuid(700))).toBe(true);
    expect(storage.document).toBe(fixture.stored);
    expect(clearHighlights).toHaveBeenCalledWith(fixture.request);
  });

  it('reports a deferred reply, a missing port and an unexpected revision', async () => {
    const {storage,repo} = seeded();
    const plan = (await repo.planHighlightClear(bookId,current))!;
    expect(await repo.clearHighlights(plan,uuid(700))).toBe(false);
    const port = storage as SyncStorage;
    port.clearHighlights = async () => ({outcome:'deferred',reason:'stale-revision'});
    expect(await repo.clearHighlights(plan,uuid(700))).toBe(false);
    port.clearHighlights = async () => ({outcome:'applied',revision:7});
    await expect(repo.clearHighlights(plan,uuid(700))).rejects.toThrow('revision');
  });
});

describe('the same EPUB imported on two devices under different file names', () => {
  it('brings the highlights of one device to the other', async () => {
    const device = async (filename: string, first: number, highlights: Highlight[]) => {
      const storage = new Storage();
      let next = first;
      const repository = new PersistentJournalRepository(storage, () => uuid(next++));
      const metadata = {id:bookId,title:'Olympos',author:'Dan Simmons',filename};
      const rows = {metadata,state:state(highlights),content:null,removed:false};
      for (const [kind,payload] of [['book',metadata],['state',rows.state]] as const) {
        storage.pending = {sequence:++storage.sequence,kind,bookId,payload:JSON.stringify(payload),capturedAt:'2026-12-26T10:00:00Z'};
        await repository.capture();
      }
      return {repository,rows};
    };
    const desktop = await device('Simmons - Olympos.epub',1000,[highlight]);
    const phone = await device('Olympos (1).epub',2000,[]);

    await phone.repository.merge(await desktop.repository.load());

    const planned = await phone.repository.planPublication(bookId,phone.rows);
    expect(planned?.plan.result.outcome.kind).toBe('applied');
    expect(planned?.plan.nextState?.highlights).toEqual([highlight]);
  });
});

describe('describing the books this device holds', () => {
  const metadata = {id:bookId,title:'Ilium',author:'Dan Simmons',filename:'ilium.epub'};
  const description: BookDescription = {
    subtitle:null,titleSort:'Ilium',authors:[{name:'Dan Simmons',sort:'Simmons, Dan'}],published:'2003-07-01',
    series:'Ilium',seriesIndex:1,publisher:null,language:'en',isbn10:null,isbn13:null,subjects:['Science Fiction'],pages:null,
  };
  const silent: BookDescription = {...description,titleSort:null,authors:null,published:null,series:null,seriesIndex:null,language:null,subjects:[]};
  const source = (found: BookDescription = description, ids = [bookId]) =>
    ({held:async () => new Set(ids),read:vi.fn(async () => found)});
  const captured = async (first = 1000) => {
    const storage = new Storage();
    let next = first;
    const repository = new PersistentJournalRepository(storage,() => uuid(next++));
    storage.pending = {sequence:1,kind:'book',bookId,payload:JSON.stringify(metadata),capturedAt:'2026-12-26T10:00:00Z'};
    await repository.capture();
    return {storage,repository};
  };
  const bookHeads = async (repository: PersistentJournalRepository) => heads(await repository.load()).get(bookId+'/book') ?? [];

  it('adds the description to a captured book as a version this device has observed', async () => {
    const {repository} = await captured();
    expect(await repository.describeBooks(source())).toBe(1);
    const [head,...others] = await bookHeads(repository);
    expect(others).toEqual([]);
    expect(head.value).toEqual({title:'Ilium',author:'Dan Simmons',filename:'ilium.epub',...description});
    expect((await repository.loadObserved()).observed[bookId+'/book']).toBe(head.id);
  });

  it('describes a book once and never overwrites another description', async () => {
    const {repository} = await captured();
    await repository.describeBooks(source());
    const again = source({...description,series:'Other'});
    expect(await repository.describeBooks(again)).toBe(0);
    expect(again.read).not.toHaveBeenCalled();
  });

  it.each([
    ['the EPUB declares nothing',source(silent)],
    ['the book is not held',source(description,[])],
  ])('writes nothing when %s', async (_case,descriptions) => {
    const {storage,repository} = await captured();
    const before = storage.document;
    expect(await repository.describeBooks(descriptions)).toBe(0);
    expect(storage.document).toBe(before);
  });

  it('leaves out a field the journal would refuse', async () => {
    const {repository} = await captured();
    await repository.describeBooks(source({...description,published:'2003-02-31',seriesIndex:-1}));
    expect((await bookHeads(repository))[0].value).toMatchObject({series:'Ilium',seriesIndex:null,published:null});
  });

  it('waits for the capture of pending edits', async () => {
    const {storage,repository} = await captured();
    storage.pending = {sequence:2,kind:'book',bookId,payload:JSON.stringify(metadata),capturedAt:'2026-12-26T10:00:00Z'};
    expect(await repository.describeBooks(source())).toBe(0);
  });

  it('keeps the description when the book is captured again', async () => {
    const {storage,repository} = await captured();
    await repository.describeBooks(source());
    storage.pending = {sequence:2,kind:'book',bookId,payload:JSON.stringify({...metadata,filename:'b.epub'}),capturedAt:'2026-12-26T10:00:00Z'};
    await repository.capture();
    expect((await bookHeads(repository))[0].value).toMatchObject({filename:'b.epub',series:'Ilium'});
  });

  describe('an edit of the metadata, staged with its description (LIB-021)', () => {
    const edited = {...metadata,title:'Ilio',author:'Dan Simmons, Ann Leckie'};
    const editedDescription: BookDescription = {...description,titleSort:'Ilio',series:'Ciclo di Ilio',seriesIndex:2,published:'2004',
      authors:[{name:'Dan Simmons',sort:'Simmons, Dan'},{name:'Ann Leckie',sort:'Leckie, Ann'}]};
    const edit = async ({storage,repository}: Awaited<ReturnType<typeof captured>>, staged: BookDescription = editedDescription) => {
      storage.pending = {sequence:2,kind:'book',bookId,payload:JSON.stringify({...edited,description:staged}),capturedAt:'2026-12-28T10:00:00Z'};
      await repository.capture();
    };
    const {id: _id,...value} = edited;

    it('replaces the version it was made on', async () => {
      const device = await captured();
      await device.repository.describeBooks(source());
      await edit(device);
      const versions = await bookHeads(device.repository);
      expect(versions).toHaveLength(1);
      expect(versions[0].value).toEqual({...value,...editedDescription});
    });

    it('can clear a field', async () => {
      const device = await captured();
      await device.repository.describeBooks(source());
      await edit(device,{...editedDescription,published:null,series:null,seriesIndex:null});
      expect((await bookHeads(device.repository))[0].value).toMatchObject({published:null,series:null,seriesIndex:null});
    });

    it('is no edit when the book already says so', async () => {
      const device = await captured();
      await edit(device);
      const before = await bookHeads(device.repository);
      await edit(device);
      expect(await bookHeads(device.repository)).toEqual(before);
    });

    it('reaches another device that holds the book', async () => {
      const desktop = await captured(1000);
      const phone = await captured(2000);
      await desktop.repository.describeBooks(source());
      await phone.repository.merge(await desktop.repository.load());
      await desktop.repository.merge(await phone.repository.load());
      expect((await desktop.repository.applyBookMetadata(metadata))?.kind).toBe('update');
      await edit(desktop);
      await phone.repository.merge(await desktop.repository.load());
      const versions = await bookHeads(phone.repository);
      expect(versions).toHaveLength(1);
      expect(versions[0].value).toMatchObject({title:'Ilio',series:'Ciclo di Ilio',seriesIndex:2});
    });
  });

  it('reaches a device that imported the same book without a conflict', async () => {
    const desktop = await captured(1000);
    const phone = await captured(2000);
    await desktop.repository.describeBooks(source());
    await phone.repository.merge(await desktop.repository.load());
    const versions = await bookHeads(phone.repository);
    expect(versions).toHaveLength(1);
    expect(versions[0].value).toMatchObject({series:'Ilium',seriesIndex:1});
    const planned = await phone.repository.planPublication(bookId,{metadata,state:null,content:null,removed:false});
    expect(planned?.plan.result.outcome.kind).toBe('applied');
  });
});
