/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { emptyState, type BookMetadata, type BookRecord, type LibraryEntry } from '../model';
import { LibraryService, metadataOf } from '../library-repository';
import type { InstallRequest, Outcome, Expected } from './materialization-contract';
import { ReaderSessionGate } from './inactive-highlights';
import type { BookProjection } from './book-materialization';
import {
  SelectedBookMaterializer,
  type TransferFlowControl,
} from './selected-book';

const id = 'a'.repeat(64);
const record: BookRecord = {id,title:'Book',author:'Author',filename:'book.epub',data:new ArrayBuffer(1)};
const canonical = {...metadataOf(record),title:'Native'};
const downloaded: BookProjection = {kind:'download',book:canonical,observedOperation:'remote-op'};

/** A catalog row as the store lists it, without enriched metadata. */
const listed = (book: BookMetadata): LibraryEntry => ({
  ...book,titleSort:null,authors:null,published:null,series:null,seriesIndex:null,language:null,
});

function fixture(existing = false) {
  const sqlite = {
    list:vi.fn(async () => existing ? [listed(canonical)] : []),
    read:vi.fn(async () => new ArrayBuffer(1)),
    importLocal:vi.fn(async (_book:BookRecord) => 'imported' as const),
  };
  const journal = {downloadBook:vi.fn(async (_id:string, read:(id:string) => Promise<ArrayBuffer | null>): Promise<BookProjection | null> => {
    await read(_id);
    return downloaded;
  })};
  const read = vi.fn(async (_id:string) => new ArrayBuffer(1));
  const gate = new ReaderSessionGate();
  const materializer = new SelectedBookMaterializer(gate,new LibraryService(sqlite),journal,read);
  return {sqlite,journal,read,gate,materializer};
}

describe('explicit selected publication download', () => {
  it('uses native metadata without consulting remote storage', async () => {
    const f = fixture(true);
    expect(await f.materializer.download(id)).toEqual({status:'already-local',book:canonical});
    expect(f.journal.downloadBook).not.toHaveBeenCalled();
    expect(f.read).not.toHaveBeenCalled();
  });
  it('invokes the guarded download only for genuine local absence', async () => {
    const f = fixture();
    expect(await f.materializer.download(id)).toEqual({status:'projected',projection:downloaded});
    expect(f.journal.downloadBook).toHaveBeenCalledWith(id,f.read);
    expect(f.read).toHaveBeenCalledWith(id);
  });
  it('forwards a catalog-bound request through the gate', async () => {
    const f = fixture();
    const selection = {bookId:id,revision:7,operationId:'remote-op'};
    expect(await f.materializer.download(id,selection)).toEqual({status:'projected',projection:downloaded});
    expect(f.journal.downloadBook).toHaveBeenCalledWith(id,f.read,selection);
  });
  it('propagates a catalog failure without contacting the provider', async () => {
    const f = fixture();
    f.sqlite.list.mockRejectedValueOnce(new Error('disk full'));
    await expect(f.materializer.download(id)).rejects.toThrow('disk full');
    expect(f.journal.downloadBook).not.toHaveBeenCalled();
    const release = f.gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();
  });
  it('excludes readers and overlapping selection until the guarded call settles', async () => {
    const f = fixture();
    const release = f.gate.tryAcquire(id)!;
    expect(await f.materializer.download(id)).toEqual({status:'deferred',reason:'book-busy'});
    expect(f.sqlite.list).not.toHaveBeenCalled();
    release();
    let finish!: (value:BookProjection | null) => void;
    f.journal.downloadBook.mockImplementationOnce(() => new Promise(resolve => {finish=resolve;}));
    const pending = f.materializer.download(id);
    await vi.waitFor(() => expect(f.journal.downloadBook).toHaveBeenCalled());
    expect(f.gate.tryAcquire(id)).toBeNull();
    expect(await f.materializer.download(id)).toEqual({status:'deferred',reason:'book-busy'});
    finish(null);
    expect(await pending).toEqual({status:'deferred',reason:'storage-contention'});
    const next = f.gate.tryAcquire(id);
    expect(next).not.toBeNull();
    next?.();
  });
  it('preserves a deferred conflict result without issuing a remote read', async () => {
    const f = fixture();
    const projection: BookProjection = {kind:'deferred',reason:'conflict'};
    f.journal.downloadBook.mockResolvedValueOnce(projection);
    expect(await f.materializer.download(id)).toEqual({status:'projected',projection});
    expect(f.read).not.toHaveBeenCalled();
  });
  it('releases its lease when the guarded download rejects', async () => {
    const f = fixture();
    f.journal.downloadBook.mockRejectedValueOnce(new Error('offline'));
    await expect(f.materializer.download(id)).rejects.toThrow('offline');
    const release = f.gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();
  });
  it('rejects invalid identity before any storage access', async () => {
    const f = fixture();
    await expect(f.materializer.download('invalid')).rejects.toThrow('Invalid publication identity');
    expect(f.sqlite.list).not.toHaveBeenCalled();
  });
});

const TRANSFER_LEASE = '11111111-1111-4111-8111-111111111111';
const TRANSFER_OP = '00000000-0000-4000-8000-000000000123';

function epubBytes(): ArrayBuffer {
  const data = zipSync({
    mimetype:[strToU8('application/epub+zip'),{level:0}],
    'META-INF/container.xml':strToU8('<container/>'),
  });
  return new Uint8Array(data).buffer;
}

async function epubIdentity(bytes: ArrayBuffer): Promise<string> {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
    byte => byte.toString(16).padStart(2,'0'),
  ).join('');
}

function decodeBase64(encoded: string): Uint8Array {
  return Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
}

function flowControl(cancelled = false) {
  let generation = 1;
  let active = !cancelled;
  const control: TransferFlowControl = {
    generation: () => generation,
    isCurrent: value => active && value === generation,
  };
  return {
    control,
    cancel() { generation += 1; active = false; },
  };
}

async function transferFixture(
  kind: 'download' | 'redownload',
  options: { local?: BookMetadata | null; bytes?: ArrayBuffer; flow?: TransferFlowControl } = {},
) {
  const bytes = options.bytes ?? epubBytes();
  const id = await epubIdentity(bytes);
  const metadata: BookMetadata = {id,title:'Book',author:'Author',filename:'book.epub'};
  const local = options.local === undefined
    ? (kind === 'redownload' ? metadata : undefined)
    : options.local ?? undefined;
  const sqlite = {
    // list_library omits content-absent rows, so an evicted publication is not listed.
    list: vi.fn(async () => kind === 'download' && local ? [listed(local)] : []),
    read: vi.fn(async () => bytes),
    importLocal: vi.fn(async () => 'imported' as const),
  };
  const retained = {getMetadata: vi.fn(async (_id: string) => local)};
  const journal = {
    downloadBook: vi.fn(async (): Promise<BookProjection | null> => downloaded),
  };
  const read = vi.fn(async (_id: string): Promise<ArrayBuffer | null> => bytes);
  const leases = {
    acquireBookLease: vi.fn(async (_input: unknown): Promise<
      {kind:'acquired';leaseId:string}|{kind:'deferred';reason:'reader-busy'|'contention'}
    > => ({kind:'acquired',leaseId:TRANSFER_LEASE})),
    releaseBookLease: vi.fn(async (_input: unknown) => ({released:true})),
  };
  const transfer = {
    installSyncContent: vi.fn(async (_input: InstallRequest): Promise<Outcome> =>
      ({kind:'applied',revision:9})),
    redownloadSyncContent: vi.fn(async (_input: InstallRequest): Promise<Outcome> =>
      ({kind:'applied',revision:9})),
  };
  const gate = new ReaderSessionGate();
  const materializer = new SelectedBookMaterializer(
    gate,
    new LibraryService(sqlite),
    journal,
    read,
    {leases,transfer,retained},
  );
  const expected: Expected = {
    metadata: local ?? null,
    state: {...emptyState(id), cfi:'saved-position'},
    content: local ? {kind:'absent',generation:2} : null,
    removed: false,
  };
  const selection = {bookId:id, revision:7, operationId:TRANSFER_OP, kind};
  return {
    id, bytes, metadata, local, sqlite, retained, journal, read, leases, transfer, gate,
    materializer, expected, selection,
    flow: options.flow ?? flowControl().control,
  };
}

describe('explicit confirmed initial download and redownload', () => {
  it('performs no body read or transfer before confirmation and installs one verified body', async () => {
    const f = await transferFixture('download');
    expect(f.read).not.toHaveBeenCalled();
    expect(f.transfer.installSyncContent).not.toHaveBeenCalled();
    expect(f.transfer.redownloadSyncContent).not.toHaveBeenCalled();
    expect(f.leases.acquireBookLease).not.toHaveBeenCalled();

    const result = await f.materializer.transfer({
      selection:f.selection, expected:f.expected, flow:f.flow,
    });
    expect(result).toEqual({status:'outcome',outcome:{kind:'applied',revision:9}});
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.read).toHaveBeenCalledWith(f.id,undefined);
    expect(f.leases.acquireBookLease).toHaveBeenCalledWith({bookId:f.id,mode:'mutation'});
    expect(f.transfer.installSyncContent).toHaveBeenCalledTimes(1);
    expect(f.transfer.redownloadSyncContent).not.toHaveBeenCalled();
    expect(f.journal.downloadBook).not.toHaveBeenCalled();
    const request = f.transfer.installSyncContent.mock.calls[0][0];
    expect(request).toMatchObject({
      bookId:f.id,
      revision:7,
      expected:f.expected,
      leaseId:TRANSFER_LEASE,
      bookHeadId:TRANSFER_OP,
    });
    expect(Array.from(decodeBase64(request.encoded))).toEqual(Array.from(new Uint8Array(f.bytes)));
    expect(f.leases.releaseBookLease).toHaveBeenCalledWith({
      bookId:f.id,leaseId:TRANSFER_LEASE,
    });
    const release = f.gate.tryAcquire(f.id);
    expect(release).not.toBeNull();
    release?.();
  });

  it('selects redownload without clearing observations or touching the legacy journal path', async () => {
    const f = await transferFixture('redownload');
    const result = await f.materializer.transfer({
      selection:f.selection, expected:f.expected, flow:f.flow,
    });
    expect(result).toEqual({status:'outcome',outcome:{kind:'applied',revision:9}});
    expect(f.transfer.redownloadSyncContent).toHaveBeenCalledTimes(1);
    expect(f.transfer.installSyncContent).not.toHaveBeenCalled();
    expect(f.journal.downloadBook).not.toHaveBeenCalled();
    expect(f.read).toHaveBeenCalledTimes(1);
    const request = f.transfer.redownloadSyncContent.mock.calls[0][0];
    expect(request.expected).toEqual(f.expected);
    expect(request.expected.metadata).toEqual(f.metadata);
    expect(request.expected.content).toEqual({kind:'absent',generation:2});
    expect(f.leases.releaseBookLease).toHaveBeenCalledTimes(1);
  });

  it('checks the injected flow after transfer and after preflight before dispatch', async () => {
    const f = await transferFixture('download');
    const flow = flowControl();
    f.read.mockImplementationOnce(async () => {
      flow.cancel();
      return f.bytes;
    });
    const cancelledAfterTransfer = await f.materializer.transfer({
      selection:f.selection, expected:f.expected, flow:flow.control,
    });
    expect(cancelledAfterTransfer).toEqual({
      status:'outcome', outcome:{kind:'refused',reason:'cancelled'},
    });
    expect(f.transfer.installSyncContent).not.toHaveBeenCalled();
    expect(f.leases.releaseBookLease).toHaveBeenCalledTimes(1);

    let checks = 0;
    const afterPreflight: TransferFlowControl = {
      generation: () => 1,
      isCurrent: () => ++checks < 3,
    };
    const second = await transferFixture('download', {flow:afterPreflight});
    const cancelledAfterPreflight = await second.materializer.transfer({
      selection:second.selection, expected:second.expected, flow:afterPreflight,
    });
    expect(cancelledAfterPreflight).toEqual({
      status:'outcome', outcome:{kind:'refused',reason:'cancelled'},
    });
    expect(second.read).toHaveBeenCalledTimes(1);
    expect(second.transfer.installSyncContent).not.toHaveBeenCalled();
    expect(second.transfer.redownloadSyncContent).not.toHaveBeenCalled();
    expect(second.leases.releaseBookLease).toHaveBeenCalledTimes(1);
  });

  it('never dispatches on offline or preflight failure and releases its lease', async () => {
    const offline = await transferFixture('download');
    offline.read.mockRejectedValueOnce(Object.assign(new Error('provider offline'),{code:'offline'}));
    expect(await offline.materializer.transfer({
      selection:offline.selection, expected:offline.expected, flow:offline.flow,
    })).toEqual({status:'outcome',outcome:{kind:'refused',reason:'offline'}});
    expect(offline.transfer.installSyncContent).not.toHaveBeenCalled();
    expect(offline.leases.releaseBookLease).toHaveBeenCalledTimes(1);

    const corrupt = await transferFixture('download');
    corrupt.read.mockResolvedValueOnce(new Uint8Array([1,2,3]).buffer);
    expect(await corrupt.materializer.transfer({
      selection:corrupt.selection, expected:corrupt.expected, flow:corrupt.flow,
    })).toEqual({status:'outcome',outcome:{kind:'refused',reason:'unsupported-content'}});
    expect(corrupt.read).toHaveBeenCalledTimes(1);
    expect(corrupt.transfer.installSyncContent).not.toHaveBeenCalled();
    expect(corrupt.leases.releaseBookLease).toHaveBeenCalledTimes(1);
  });

  it('refuses stale or already-local selections before any body transfer', async () => {
    const already = await transferFixture('download');
    already.sqlite.list.mockResolvedValueOnce([listed(already.metadata)]);
    expect(await already.materializer.transfer({
      selection:already.selection, expected:already.expected, flow:already.flow,
    })).toEqual({status:'already-local',book:already.metadata});
    expect(already.read).not.toHaveBeenCalled();
    expect(already.transfer.installSyncContent).not.toHaveBeenCalled();
    expect(already.leases.releaseBookLease).toHaveBeenCalledTimes(1);

    const missingMetadata = await transferFixture('redownload',{local:null});
    expect(await missingMetadata.materializer.transfer({
      selection:missingMetadata.selection,
      expected:{...missingMetadata.expected,metadata:null},
      flow:missingMetadata.flow,
    })).toEqual({status:'outcome',outcome:{kind:'refused',reason:'invalid-selection'}});
    expect(missingMetadata.read).not.toHaveBeenCalled();

    const present = await transferFixture('download');
    expect(await present.materializer.transfer({
      selection:present.selection,
      expected:{...present.expected,content:{kind:'present',generation:1,byteLength:1}},
      flow:present.flow,
    })).toEqual({status:'outcome',outcome:{kind:'refused',reason:'already-present'}});
    expect(present.read).not.toHaveBeenCalled();
  });

  it('defers to reader ownership before mutation contention without native acquisition', async () => {
    const f = await transferFixture('download');
    const readerRelease = f.gate.tryAcquire(f.id)!;
    expect(await f.materializer.transfer({
      selection:f.selection, expected:f.expected, flow:f.flow,
    })).toEqual({status:'outcome',outcome:{kind:'deferred',reason:'reader-busy'}});
    expect(f.leases.acquireBookLease).not.toHaveBeenCalled();
    expect(f.read).not.toHaveBeenCalled();
    readerRelease();

    const mutationRelease = f.gate.tryAcquire(f.id,'mutation')!;
    expect(await f.materializer.transfer({
      selection:f.selection, expected:f.expected, flow:f.flow,
    })).toEqual({status:'outcome',outcome:{kind:'deferred',reason:'contention'}});
    expect(f.leases.acquireBookLease).not.toHaveBeenCalled();
    mutationRelease();

    f.leases.acquireBookLease.mockResolvedValueOnce({kind:'deferred',reason:'contention'});
    expect(await f.materializer.transfer({
      selection:f.selection, expected:f.expected, flow:f.flow,
    })).toEqual({status:'outcome',outcome:{kind:'deferred',reason:'contention'}});
    const release = f.gate.tryAcquire(f.id);
    expect(release).not.toBeNull();
    release?.();
  });

  it('holds the lease through native settlement and keeps a committed result after cancellation', async () => {
    const f = await transferFixture('download');
    const flow = flowControl();
    let finish!: (outcome: Outcome) => void;
    f.transfer.installSyncContent.mockImplementationOnce(() => new Promise(resolve => {
      finish = resolve;
    }));
    const pending = f.materializer.transfer({
      selection:f.selection, expected:f.expected, flow:flow.control,
    });
    await vi.waitFor(() => expect(f.transfer.installSyncContent).toHaveBeenCalledTimes(1));
    flow.cancel();
    expect(f.gate.tryAcquire(f.id)).toBeNull();
    expect(f.leases.releaseBookLease).not.toHaveBeenCalled();
    finish({kind:'applied',revision:9});
    expect(await pending).toEqual({status:'outcome',outcome:{kind:'applied',revision:9}});
    expect(f.leases.releaseBookLease).toHaveBeenCalledWith({
      bookId:f.id,leaseId:TRANSFER_LEASE,
    });
    expect(f.transfer.installSyncContent).toHaveBeenCalledTimes(1);
    const release = f.gate.tryAcquire(f.id);
    expect(release).not.toBeNull();
    release?.();
  });

  it('propagates native dispatch failure and still releases the paired leases', async () => {
    const f = await transferFixture('download');
    f.transfer.installSyncContent.mockRejectedValueOnce(new Error('native storage failed'));
    await expect(f.materializer.transfer({
      selection:f.selection, expected:f.expected, flow:f.flow,
    })).rejects.toThrow('native storage failed');
    expect(f.leases.releaseBookLease).toHaveBeenCalledTimes(1);
    const release = f.gate.tryAcquire(f.id);
    expect(release).not.toBeNull();
    release?.();
  });

  it('redownloads an evicted publication that list_library omits, through retained metadata', async () => {
    const f = await transferFixture('redownload');
    expect(await f.materializer.transfer({
      selection:f.selection, expected:f.expected, flow:f.flow,
    })).toEqual({status:'outcome',outcome:{kind:'applied',revision:9}});
    expect(f.retained.getMetadata).toHaveBeenCalledWith(f.id);
  });

  it('keeps a committed transfer when the lease release fails and reports it', async () => {
    const f = await transferFixture('download');
    f.leases.releaseBookLease.mockRejectedValueOnce(new Error('release failed'));
    expect(await f.materializer.transfer({
      selection:f.selection, expected:f.expected, flow:f.flow,
    })).toEqual({status:'outcome',outcome:{kind:'applied',revision:9},leaseReleaseFailed:true});
  });

  it('hands the cancellation signal to the body read', async () => {
    const f = await transferFixture('download');
    const signal = new AbortController().signal;
    await f.materializer.transfer({
      selection:f.selection, expected:f.expected, flow:f.flow, signal,
    });
    expect(f.read).toHaveBeenCalledWith(f.id,signal);
  });
});
