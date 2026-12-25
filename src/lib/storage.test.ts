/* SPDX-License-Identifier: MPL-2.0 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { emptyState, type ReadingState } from './model';

const host = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  isTauri: vi.fn<() => boolean>(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke, isTauri: host.isTauri }));

const BOOK = 'a'.repeat(64);
const LEASE_ID = '11111111-1111-4111-8111-111111111111';
const SENTINEL = 'SENTINEL SELECT * FROM reading_states /home/private/note.epub';

const committed: ReadingState = {
  id: BOOK,
  cfi: 'epubcfi(/6/4)',
  highlights: [],
  wordsPerMinute: 225,
};
const updated: ReadingState = {...committed,cfi:'epubcfi(/6/8)'};
const bytes = new Uint8Array([0,1,127,255]).buffer;

function rejectIdb() {
  const open = vi.fn(() => {
    throw new Error('IndexedDB must not be accessed');
  });
  vi.stubGlobal('indexedDB', { open });
  return open;
}

beforeEach(() => {
  host.invoke.mockReset();
  host.isTauri.mockReset().mockReturnValue(true);
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('native storage composition', () => {
  it('uses v2 reads and leased writes before releasing the reader lease', async () => {
    const open = rejectIdb();
    host.invoke.mockImplementation(command => {
      switch (command) {
        case 'read_publication_v2': return Promise.resolve(bytes);
        case 'read_reading_state_v2': return Promise.resolve(committed);
        case 'acquire_book_lease':
          return Promise.resolve({kind:'acquired',leaseId:LEASE_ID});
        case 'write_leased_reading_state': return Promise.resolve({saved:true});
        case 'release_book_lease': return Promise.resolve({released:true});
        default: return Promise.reject(new Error('Unexpected native command: ' + command));
      }
    });
    const storage = await import('./storage');
    expect(host.invoke).not.toHaveBeenCalled();

    const readBytes = await storage.readBook(BOOK);
    if (!(readBytes instanceof ArrayBuffer)) throw new Error('expected binary bytes');
    expect(new Uint8Array(readBytes)).toEqual(new Uint8Array(bytes));
    expect(host.invoke).toHaveBeenLastCalledWith('read_publication_v2', {
      input: {bookId:BOOK},
    });
    expect(await storage.getState(BOOK)).toEqual(committed);
    expect(host.invoke).toHaveBeenLastCalledWith('read_reading_state_v2', {
      input: {bookId:BOOK},
    });

    const session = await storage.openReaderSession(BOOK);
    expect(session).not.toBeNull();
    expect(host.invoke).toHaveBeenLastCalledWith('acquire_book_lease', {
      input: {bookId:BOOK,mode:'reader'},
    });
    expect(await session!.readState()).toEqual(committed);
    expect(await session!.readBook()).toEqual(bytes);

    const onError = vi.fn();
    session!.enqueueState(updated,onError);
    await session!.close();
    expect(onError).not.toHaveBeenCalled();
    expect(host.invoke).toHaveBeenCalledWith('write_leased_reading_state', {
      input: {leaseId:LEASE_ID,state:updated},
    });
    expect(host.invoke).toHaveBeenCalledWith('release_book_lease', {
      input: {bookId:BOOK,leaseId:LEASE_ID},
    });

    const commands = host.invoke.mock.calls.map(([command]) => command);
    expect(commands).not.toContain('read_publication');
    expect(commands).not.toContain('read_reading_state');
    expect(commands).not.toContain('write_reading_state');
    expect(commands).not.toContain('migrate_reading_state');
    const sessionAcquire = commands.lastIndexOf('acquire_book_lease');
    expect(sessionAcquire).toBeGreaterThan(-1);
    expect(sessionAcquire).toBeLessThan(commands.lastIndexOf('read_reading_state_v2'));
    expect(sessionAcquire).toBeLessThan(commands.lastIndexOf('read_publication_v2'));
    expect(commands.indexOf('write_leased_reading_state')).toBeLessThan(
      commands.indexOf('release_book_lease'),
    );
    expect(open).not.toHaveBeenCalled();
  });

  it('writes App-style state through the active reader lease and never IndexedDB', async () => {
    const open = rejectIdb();
    host.invoke.mockImplementation(command => {
      switch (command) {
        case 'acquire_book_lease':
          return Promise.resolve({kind:'acquired',leaseId:LEASE_ID});
        case 'write_leased_reading_state': return Promise.resolve({saved:true});
        case 'release_book_lease': return Promise.resolve({released:true});
        default: return Promise.reject(new Error('Unexpected native command: ' + command));
      }
    });
    const storage = await import('./storage');
    await expect(storage.saveState(updated)).rejects.toMatchObject({code:'invalid-request'});
    expect(host.invoke).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();

    const session = await storage.openReaderSession(BOOK);
    await storage.saveState(updated);
    expect(host.invoke).toHaveBeenCalledWith('write_leased_reading_state', {
      input: {leaseId:LEASE_ID,state:updated},
    });
    await session!.close();
    expect(host.invoke.mock.calls.map(([command]) => command)).not.toContain('write_reading_state');
    expect(open).not.toHaveBeenCalled();
  });

  it('propagates native failures without legacy commands or IndexedDB fallback', async () => {
    const open = rejectIdb();
    host.invoke.mockImplementation(command => {
      if (command === 'read_publication_v2' || command === 'read_reading_state_v2') {
        return Promise.reject({code:'invalid-request',message:SENTINEL});
      }
      if (command === 'acquire_book_lease') {
        return Promise.resolve({kind:'acquired',leaseId:LEASE_ID});
      }
      if (command === 'write_leased_reading_state') {
        return Promise.reject({code:'storage-error',message:SENTINEL});
      }
      if (command === 'release_book_lease') return Promise.resolve({released:true});
      return Promise.reject(new Error('Unexpected native command: ' + command));
    });
    const storage = await import('./storage');
    await expect(storage.readBook(BOOK)).rejects.toMatchObject({code:'invalid-request'});
    await expect(storage.getState(BOOK)).rejects.toMatchObject({code:'invalid-request'});

    const session = await storage.openReaderSession(BOOK);
    const onError = vi.fn();
    session!.enqueueState(updated,onError);
    // A save that never landed must not look like a clean close: the lease is
    // still released, then close() reports the retained failure (FR-18).
    await expect(session!.close()).rejects.toMatchObject({name:'ReaderSaveFailedError'});
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({code:'storage-error'}));
    expect(host.invoke).toHaveBeenCalledWith('release_book_lease', expect.anything());
    expect(host.invoke.mock.calls.map(([command]) => command)).not.toContain('write_reading_state');
    expect(host.invoke.mock.calls.map(([command]) => command)).not.toContain('read_reading_state');
    expect(host.invoke.mock.calls.map(([command]) => command)).not.toContain('read_publication');
    expect(open).not.toHaveBeenCalled();
  });
});

describe('native materialization session composition', () => {
  const DEVICE = '22222222-2222-4222-8222-222222222222';
  const OTHER = '33333333-3333-4333-8333-333333333333';
  const op = (index: number) => '00000000-0000-4000-8000-' + String(index).padStart(12,'0');
  const metadata = {title:'Book',author:'Author',filename:'book.epub'};
  const highlight = {
    id:'44444444-4444-4444-8444-444444444444',cfi:'epubcfi(/6/4!/4/2/1:0)',section:1,
    chapter:'One',offset:0,text:'Quoted',note:'',createdAt:'2026-01-01T00:00:00Z',
  };

  async function composedFixture() {
    const bookBytes = new Uint8Array(zipSync({
      mimetype:[strToU8('application/epub+zip'),{level:0}],
      'META-INF/container.xml':strToU8('<container/>'),
    })).buffer;
    const bookId = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bookBytes)),
      byte => byte.toString(16).padStart(2,'0')).join('');
    const state: ReadingState = {id:bookId,cfi:'epubcfi(/6/4)',highlights:[highlight],wordsPerMinute:250};
    const progress = (index: number, deviceId: string, cfi: string) => ({
      kind:'progress',bookId,deviceId,id:op(index),parents:[],
      value:{cfi,wordsPerMinute:250,readAt:'2026-01-01T00:00:00Z'},
    });
    const document = JSON.stringify({
      version:1,
      deviceId:DEVICE,
      journal:{version:1,operations:[
        {kind:'book',bookId,id:op(1),parents:[],value:metadata},
        {kind:'highlight',bookId,highlightId:highlight.id,id:op(2),parents:[],value:highlight},
        {kind:'highlight',bookId,highlightId:highlight.id,id:op(3),parents:[op(2)],value:{...highlight,note:'Remote'}},
        progress(4,DEVICE,'epubcfi(/6/4)'),
        progress(5,OTHER,'epubcfi(/6/8)'),
      ]},
      observed:{
        [bookId+'/book']:op(1),
        [bookId+'/highlight/'+highlight.id]:op(2),
        [bookId+'/progress/'+DEVICE]:op(4),
      },
    });
    host.invoke.mockImplementation(command => {
      switch (command) {
        case 'list_materialization_catalog':
          return Promise.resolve({revision:7,pendingCapture:false,items:[{
            metadata:{id:bookId,...metadata},
            content:{kind:'present',generation:1,byteLength:bookBytes.byteLength},
            removed:false,recoverability:{kind:'missing'},
          }]});
        case 'read_sync_snapshot': return Promise.resolve({revision:7,document,pending:null});
        case 'read_reading_state_v2': return Promise.resolve(state);
        case 'read_publication_v2': return Promise.resolve(bookBytes);
        case 'acquire_book_lease': return Promise.resolve({kind:'acquired',leaseId:LEASE_ID});
        case 'release_book_lease': return Promise.resolve({released:true});
        case 'adopt_sync_resume': return Promise.resolve({kind:'applied',revision:8});
        case 'apply_sync_publication':
          return Promise.resolve({bookId,outcome:{kind:'applied',revision:8},entities:[]});
        default: return Promise.reject(new Error('Unexpected native command: ' + command));
      }
    });
    const storage = await import('./storage');
    const destroy = vi.fn();
    const session = storage.nativeMaterializationSession({
      localDeviceId:DEVICE,
      locator:() => ({resolveLocator:async (_bytes, cfi) => ({kind:'resolved',cfi}),destroy}),
    });
    if (!session) throw new Error('expected a native session');
    return {session,bookId,destroy};
  }

  async function confirmOtherDevice(f: Awaited<ReturnType<typeof composedFixture>>) {
    const loaded = await f.session.loadResumeReview(f.bookId);
    if (!('review' in loaded)) throw new Error('expected a resume review');
    const candidate = loaded.review.candidates.find(item => item.deviceId === OTHER);
    if (!candidate) throw new Error('expected the other device candidate');
    return f.session.confirmResumeAdoption({review:loaded.review,selection:{
      deviceId:candidate.deviceId,progressId:candidate.operationId,
      deviceHeads:candidate.deviceHeads,cfi:candidate.cfi,
    }});
  }

  it('loads and adopts a resume choice from the v2 local body without opening IndexedDB', async () => {
    const open = rejectIdb();
    const f = await composedFixture();
    expect(await confirmOtherDevice(f)).toMatchObject({
      kind:'outcome',outcome:{kind:'applied',revision:8},
      adopted:{staging:{laterCaptureParent:op(4)}},
    });
    const commands = host.invoke.mock.calls.map(([command]) => command);
    expect(commands).toContain('read_publication_v2');
    expect(commands).not.toContain('read_publication');
    expect(commands.indexOf('read_publication_v2')).toBeLessThan(commands.indexOf('adopt_sync_resume'));
    expect(f.destroy).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  it('projects a remote note over a highlight the sync document records as observed', async () => {
    rejectIdb();
    const f = await composedFixture();
    expect(await f.session.projectPublication(f.bookId)).toMatchObject({
      kind:'report',report:{publications:[{outcome:{kind:'applied'}}]},
    });
    expect(host.invoke).toHaveBeenCalledWith('apply_sync_publication',expect.anything());
  });

  it('imports a local book through the native command and never touches IndexedDB', async () => {
    const open = rejectIdb();
    host.invoke.mockImplementation(command =>
      command === 'import_local_publication'
        ? Promise.resolve({ status: 'imported' })
        : Promise.reject(new Error('Unexpected native command: ' + command)));
    const storage = await import('./storage');
    const book = { id: BOOK, title: 'T', author: 'A', filename: 'a.epub', data: bytes };
    await expect(storage.importLocalBook(book)).resolves.toBe('imported');
    host.invoke.mockRejectedValueOnce({ code: 'malformed', message: SENTINEL });
    await expect(storage.importLocalBook(book)).rejects.toMatchObject({ code: 'malformed' });
    expect(open).not.toHaveBeenCalled();
  });
});

describe('native app has no IndexedDB path', () => {
  const DEVICE = '22222222-2222-4222-8222-222222222222';
  const document = JSON.stringify({version:1,deviceId:DEVICE,journal:{version:1,operations:[]},observed:{}});

  it('never opens IndexedDB for absent native rows, catalog, conflicts or lifecycle', async () => {
    const open = rejectIdb();
    host.invoke.mockImplementation(command => {
      switch (command) {
        case 'list_library': return Promise.resolve([]);
        case 'read_reading_state_v2': return Promise.resolve(null);
        case 'read_publication_v2': return Promise.resolve(bytes);
        case 'list_materialization_catalog':
          return Promise.resolve({revision:7,pendingCapture:false,items:[]});
        case 'read_sync_snapshot': return Promise.resolve({revision:7,document,pending:null});
        case 'acquire_book_lease': return Promise.resolve({kind:'acquired',leaseId:LEASE_ID});
        case 'release_book_lease': return Promise.resolve({released:true});
        default: return Promise.reject(new Error('Unexpected native command: ' + command));
      }
    });
    const storage = await import('./storage');

    expect(await storage.listBooks()).toEqual([]);
    expect(await storage.getState(BOOK)).toEqual(emptyState(BOOK));
    await storage.readBook(BOOK);
    expect(await storage.nativeCatalogAvailability()).toEqual({revision:7,entries:[]});
    await storage.nativeRemoteBookConflictResolver()!.resolve(
      {bookId:BOOK,revision:7,headIds:['live','delete'],selectedId:'live'},
    ).catch(() => {}); // The empty journal holds no conflict; only the storage path matters.
    const session = storage.nativeMaterializationSession({
      localDeviceId:DEVICE,
      locator:() => ({resolveLocator:async (_bytes, cfi) => ({kind:'resolved',cfi}),destroy:() => {}}),
    });
    await session!.loadResumeReview(BOOK);

    const commands = host.invoke.mock.calls.map(([command]) => command);
    expect(commands).toContain('read_sync_snapshot');
    expect(commands).not.toContain('migrate_reading_state');
    expect(commands).not.toContain('import_publication');
    expect(commands).not.toContain('write_leased_reading_state');
    expect(open).not.toHaveBeenCalled();
  });
});

describe('browser preview storage composition', () => {
  /** Minimal in-memory stand-in for the preview object stores. A transaction
   * completes once no request is left, as IndexedDB does. */
  function memoryIdb() {
    const stores = {books:new Map<string,unknown>(),states:new Map<string,unknown>(),
      covers:new Map<string,unknown>(),marks:new Map<string,unknown>()};
    const transaction = (name: keyof typeof stores) => {
      let outstanding = 0;
      const tx = {oncomplete: () => {}, objectStore: () => store};
      const request = <T>(result: T) => {
        const pending = {result, onsuccess: () => {}};
        outstanding += 1;
        queueMicrotask(() => {
          pending.onsuccess();
          outstanding -= 1;
          if (outstanding === 0) tx.oncomplete();
        });
        return pending;
      };
      const store = {
        get: (key: string) => request(structuredClone(stores[name].get(key))),
        getAll: () => request(structuredClone([...stores[name].values()])),
        getAllKeys: () => request([...stores[name].keys()]),
        put: (value: {id:string}) => {
          stores[name].set(value.id, value);
          return request(value.id);
        },
      };
      return tx;
    };
    const open = vi.fn(() => {
      const pending = {result:{transaction}, onsuccess: () => {}};
      queueMicrotask(() => pending.onsuccess());
      return pending;
    });
    vi.stubGlobal('indexedDB', { open });
    return {open,stores};
  }

  it('reads and writes the minima-poc stores and never calls native commands', async () => {
    host.isTauri.mockReturnValue(false);
    const idb = memoryIdb();
    const storage = await import('./storage');
    const book = {id:BOOK,title:'T',author:'A',filename:'a.epub',data:bytes};

    await expect(storage.importLocalBook(book)).resolves.toBe('imported');
    await expect(storage.importLocalBook(book)).resolves.toBe('duplicate');
    expect(await storage.listBooks()).toStrictEqual([{id:BOOK,title:'T',author:'A',filename:'a.epub',
      titleSort:null,authors:null,published:null,series:null,seriesIndex:null,language:null}]);
    expect(await storage.readBook(BOOK)).toEqual(bytes);
    await storage.saveState(updated);
    expect(await storage.getState(BOOK)).toEqual(updated);
    expect(idb.stores.states.get(BOOK)).toEqual(updated);
    expect(idb.open).toHaveBeenCalledWith('minima-poc', 3);
    const image = new Blob([new Uint8Array([0xff,0xd8,0xff])],{type:'image/jpeg'});
    idb.stores.covers.set(BOOK,{id:BOOK,type:'image/jpeg',bytes:await image.arrayBuffer()});
    let shown: Blob | undefined;
    vi.stubGlobal('URL',{createObjectURL:(blob: Blob) => { shown = blob; return 'blob:cover'; },revokeObjectURL:() => {}});
    expect(await storage.coverShelf().url(BOOK)).toBe('blob:cover');
    expect(shown?.type).toBe('image/jpeg');
    expect(new Uint8Array(await shown!.arrayBuffer())).toEqual(new Uint8Array([0xff,0xd8,0xff]));
    expect(storage.nativeCatalogAvailability()).toBeUndefined();
    expect(host.invoke).not.toHaveBeenCalled();
  });

  const highlight = {
    id:'44444444-4444-4444-8444-444444444444',cfi:'epubcfi(/6/4!/4/2/1:0)',section:1,
    chapter:'One',offset:0,text:'Quoted',note:'Noted',createdAt:'2026-12-19T00:00:00Z',
  };
  const read: ReadingState = {...updated,highlights:[highlight,{...highlight,id:'second',note:''}],fraction:0.4};

  async function preview() {
    host.isTauri.mockReturnValue(false);
    const idb = memoryIdb();
    idb.stores.states.set(BOOK,read);
    const storage = await import('./storage');
    const marks = async () => (await storage.readingMarks()).get(BOOK);
    return {idb,storage,marks};
  }

  it('derives preview marks and round-trips finishedAt and null', async () => {
    const {idb,storage,marks} = await preview();
    expect(await marks()).toEqual({mark:{kind:'progress',fraction:0.4},highlights:2,notes:1,finishedBasis:[]});

    expect(await storage.bookActions.markFinished(BOOK)).toEqual({kind:'done'});
    expect(idb.stores.marks.get(BOOK)).toEqual({id:BOOK,finishedAt:expect.stringMatching(/^\d{4}-\d\d-\d\dT/)});
    const finished = await marks();
    expect(finished?.mark).toEqual({kind:'finished'});

    expect(await storage.bookActions.markUnfinished(BOOK,finished!.finishedBasis)).toEqual({kind:'done'});
    expect(idb.stores.marks.get(BOOK)).toEqual({id:BOOK,finishedAt:null});
    expect((await marks())?.mark).toEqual({kind:'progress',fraction:0.4});
    expect(idb.stores.states.get(BOOK)).toEqual(read);
    expect(host.invoke).not.toHaveBeenCalled();
  });

  it('keeps the first finishedAt when a finished book is finished again', async () => {
    const {idb,storage} = await preview();
    idb.stores.marks.set(BOOK,{id:BOOK,finishedAt:'2026-01-01T00:00:00Z'});
    expect(await storage.bookActions.finishFromReader(BOOK)).toEqual({kind:'done'});
    expect(idb.stores.marks.get(BOOK)).toEqual({id:BOOK,finishedAt:'2026-01-01T00:00:00Z'});
  });

  it('gives a malformed preview row no progress and no highlights', async () => {
    const {idb,marks} = await preview();
    idb.stores.states.set(BOOK,{id:BOOK,cfi:'x',highlights:'bad',fraction:'x'});
    expect(await marks()).toEqual({mark:{kind:'none'},highlights:0,notes:0,finishedBasis:[]});
  });

  it('clears highlights and keeps cfi, pace and fraction', async () => {
    const {idb,storage} = await preview();
    const plan = await storage.bookActions.planClear(BOOK);
    expect(plan).toMatchObject({bookId:BOOK,highlights:2,notes:1});
    expect(await storage.bookActions.confirmClear(plan!)).toEqual({kind:'done'});
    expect(idb.stores.states.get(BOOK)).toEqual({...read,highlights:[]});
    expect(await storage.bookActions.planClear(BOOK)).toBeNull();
    expect(await storage.bookActions.planClear('b'.repeat(64))).toBeNull();
    expect(host.invoke).not.toHaveBeenCalled();
  });

  it('removes nothing when a highlight changed after the count', async () => {
    const {idb,storage} = await preview();
    const plan = await storage.bookActions.planClear(BOOK);
    const changed = {...read,highlights:[...read.highlights,{...highlight,id:'third'}]};
    idb.stores.states.set(BOOK,changed);
    expect(await storage.bookActions.confirmClear(plan!)).toEqual({kind:'failed',reason:'changed'});
    expect(idb.stores.states.get(BOOK)).toEqual(changed);
  });
});

describe('native marks and book actions composition', () => {
  const DEVICE = '22222222-2222-4222-8222-222222222222';
  const HEAD = '00000000-0000-4000-8000-000000000001';
  const document = JSON.stringify({version:1,deviceId:DEVICE,observed:{},journal:{version:2,operations:[
    {kind:'finished',bookId:BOOK,id:HEAD,parents:[],value:{finishedAt:'2026-01-01T00:00:00Z'}},
  ]}});
  const highlight = {
    id:'44444444-4444-4444-8444-444444444444',cfi:'c',section:0,chapter:'One',offset:0,
    text:'t',note:'',createdAt:'2026-12-19T00:00:00Z',
  };
  const annotated: ReadingState = {...committed,highlights:[highlight]};

  function nativeHost(overrides: Record<string,() => Promise<unknown>> = {}) {
    const replies: Record<string,() => Promise<unknown>> = {
      list_reading_marks: async () => ({items:[{bookId:BOOK,positioned:true,fraction:0.4,highlights:1}]}),
      read_sync_snapshot: async () => ({revision:7,document,pending:null}),
      commit_sync_snapshot: async () => true,
      read_reading_state_v2: async () => annotated,
      clear_book_highlights: async () => ({outcome:'applied',revision:8}),
      acquire_book_lease: async () => ({kind:'acquired',leaseId:LEASE_ID}),
      release_book_lease: async () => ({released:true}),
      ...overrides,
    };
    host.invoke.mockImplementation(command =>
      replies[command]?.() ?? Promise.reject(new Error('Unexpected native command: ' + command)));
    return () => host.invoke.mock.calls.map(([command]) => command);
  }

  it('merges native rows with the journal in the marks source', async () => {
    const open = rejectIdb();
    const commands = nativeHost();
    const storage = await import('./storage');
    expect(commands()).toEqual([]);
    expect((await storage.readingMarks()).get(BOOK))
      .toEqual({mark:{kind:'finished'},highlights:1,notes:0,finishedBasis:[HEAD]});
    expect(commands().sort()).toEqual(['list_reading_marks','read_sync_snapshot']);
    expect(open).not.toHaveBeenCalled();
  });

  it('writes finished to the journal under the mutation lease', async () => {
    const open = rejectIdb();
    const commands = nativeHost();
    const storage = await import('./storage');
    expect(await storage.bookActions.markUnfinished(BOOK,[HEAD])).toEqual({kind:'done'});
    expect(host.invoke).toHaveBeenCalledWith('acquire_book_lease',{input:{bookId:BOOK,mode:'mutation'}});
    expect(commands()).toEqual(['acquire_book_lease','read_sync_snapshot','commit_sync_snapshot','release_book_lease']);
    expect(open).not.toHaveBeenCalled();
  });

  it('plans from the journal and state, then clears under the lease', async () => {
    const open = rejectIdb();
    const commands = nativeHost();
    const storage = await import('./storage');
    const plan = await storage.bookActions.planClear(BOOK);
    expect(plan).toMatchObject({highlights:1,notes:0});
    expect(await storage.bookActions.confirmClear(plan!)).toEqual({kind:'done'});
    expect(host.invoke).toHaveBeenCalledWith('clear_book_highlights',
      {input:expect.objectContaining({leaseId:LEASE_ID,bookId:BOOK,revision:7,expected:annotated})});
    expect(commands().at(-1)).toBe('release_book_lease');
    expect(open).not.toHaveBeenCalled();
  });

  it('reports failed native writes without falling back to IndexedDB', async () => {
    const open = rejectIdb();
    const fail = () => Promise.reject({code:'storage-error',message:SENTINEL});
    nativeHost({commit_sync_snapshot:fail,clear_book_highlights:fail});
    const storage = await import('./storage');
    const failed = {kind:'failed',reason:'storage'};
    expect(await storage.bookActions.markUnfinished(BOOK,[HEAD])).toEqual(failed);
    const plan = await storage.bookActions.planClear(BOOK);
    expect(await storage.bookActions.confirmClear(plan!)).toEqual(failed);
    expect(open).not.toHaveBeenCalled();
  });
});
