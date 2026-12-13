/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { PersistentJournalRepository, type PendingSnapshot, type StorageSnapshot, type SyncStorage } from './persistent';
import type { CycleControl } from './engine';
import { appendChange, emptyJournal, heads, type Change } from './journal';
import type { ReadingState, Highlight, BookMetadata } from '../model';
const uuid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const bookId = 'a'.repeat(64), highlightId = uuid(100);
const highlight: Highlight = {id:highlightId,cfi:'epubcfi(/6/2)',section:0,chapter:'One',offset:0,text:'Quote',note:'Original',createdAt:'2026-12-08'};
const state = (highlights: Highlight[] = [highlight]): ReadingState => ({id:bookId,cfi:'epubcfi(/6/2)',highlights,wordsPerMinute:225});
class Storage implements SyncStorage {
  revision=0; document:string|null=null; pending:PendingSnapshot|null=null; sequence=0;
  rejectNext=false;
  applied: ReadingState | null=null;
  expectedState: ReadingState | null | undefined;
  appliedBook: BookMetadata | null=null;
  async insertBook(revision:number, document:string, next:BookMetadata, _bytes:ArrayBuffer) {
    if (this.rejectNext || this.pending || this.revision!==revision || this.appliedBook) return false;
    this.appliedBook=next; this.document=document; this.revision++; return true;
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
    this.appliedBook=next; this.document=document; this.revision++; return true;
  }
  async applyHighlights(revision:number, document:string, expected:ReadingState | null, next:ReadingState) {
    if (this.rejectNext || this.pending || this.revision!==revision) return false;
    this.expectedState=expected;
    this.applied=next; this.document=document; this.revision++; return true;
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
    if (this.pending?.sequence === acknowledge) this.pending=null;
    return true;
  }
}
function setup() {
  const storage=new Storage(); let next=1;
  const repository=() => new PersistentJournalRepository(storage,()=>uuid(next++));
  return {storage,repository};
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
      change:{kind:'book',bookId,value:metadata},parents:selection.headIds,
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
    expect(result).toEqual({revision,entries:[
      {bookId,status:'live',observedOperation:observed,versions:[{operationId:uuid(204),metadata:{id:bookId,...metadata,title:'Updated'}}]},
      {bookId:remoteId,status:'live',observedOperation:null,versions:[{operationId:uuid(199),metadata:{id:remoteId,...metadata}}]},
      {bookId:deletedId,status:'tombstone',observedOperation:null,versions:[{operationId:uuid(200),metadata:null}]},
      {bookId:conflictId,status:'conflict',observedOperation:null,versions:[
        {operationId:uuid(201),metadata:{id:conflictId,...metadata}},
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
