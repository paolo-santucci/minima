/* SPDX-License-Identifier: MPL-2.0 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookMetadata, Highlight, ReadingState } from '../model';
import type {
  AcquireLeaseRequest,
  AdoptRequest,
  AnnotationRequest,
  CatalogReply,
  EvictRequest,
  InstallRequest,
  ProjectRequest,
  PublicationResult,
  ReleaseLeaseRequest,
  RemoveRequest,
  RestoreRequest,
  VerifyRequest,
  WriteLeasedStateRequest,
} from './materialization-contract';
import { MAX_PUBLICATION_BYTES } from './publications';
import { messageFor } from './settings';
import {
  nativeJournalRepository,
  nativeMaterializationIpc,
} from './native-repository';

const host = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  isTauri: vi.fn<() => boolean>(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke, isTauri: host.isTauri }));

const BOOK = 'a'.repeat(64);
const OTHER_BOOK = 'b'.repeat(64);
const LEASE_ID = '11111111-1111-4111-8111-111111111111';
const HIGHLIGHT_ID = '22222222-2222-4222-8222-222222222222';
const DEVICE_ID = '33333333-3333-4333-8333-333333333333';
const EVIDENCE_ID = '44444444-4444-4444-8444-444444444444';
const SENTINEL = 'SENTINEL SELECT * FROM books /home/private/note.epub private note text';

function headId(index: number): string {
  return `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
}

function heads(count: number): string[] {
  return Array.from({ length: count }, (_, index) => headId(index + 1));
}

const metadata: BookMetadata = {
  id: BOOK,
  title: 'Sample Book',
  author: 'Sample Author',
  filename: 'sample.epub',
};

const highlight: Highlight = {
  id: HIGHLIGHT_ID,
  cfi: 'epubcfi(/6/4!/4/2/1:0)',
  section: 1,
  chapter: 'Chapter One',
  offset: 12,
  text: 'A quoted passage.',
  note: 'A private note.',
  createdAt: '2026-12-13T10:00:00Z',
};

const state: ReadingState = {
  id: BOOK,
  cfi: 'epubcfi(/6/4)',
  highlights: [highlight],
  wordsPerMinute: 225,
};

const presentContent = { kind: 'present' as const, generation: 2, byteLength: 1024 };
const absentContent = { kind: 'absent' as const, generation: 3 };

const expected = {
  metadata,
  state,
  content: presentContent,
  removed: false,
};

const guard = {
  bookId: BOOK,
  revision: 7,
  expected,
  leaseId: LEASE_ID,
};

const projectLive: ProjectRequest = {
  ...guard,
  kind: 'live',
  bookHeadId: headId(1),
  highlightHeads: [{ highlightId: HIGHLIGHT_ID, operationId: headId(2) }],
  nextMetadata: metadata,
  nextState: state,
};

const projectTombstone: ProjectRequest = {
  ...guard,
  kind: 'tombstone',
  bookHeadId: headId(1),
};

const annotationRequest: AnnotationRequest = {
  ...guard,
  bookHeads: [headId(2), headId(3)],
  highlightId: HIGHLIGHT_ID,
  reviewedHeads: [headId(4), headId(5)],
  resolution: { operationId: headId(6), value: highlight },
};

const installRequest: InstallRequest = {
  ...guard,
  bookHeadId: headId(1),
  encoded: 'AP+A',
};

const verifyRequest: VerifyRequest = {
  bookId: BOOK,
  revision: 11,
  bookHeadId: headId(1),
  runId: 'foreground-42',
};

const evictRequest: EvictRequest = {
  ...guard,
  evidenceId: EVIDENCE_ID,
};

const removeRequest: RemoveRequest = {
  ...guard,
  reviewedHeads: [headId(1), headId(2)],
  operationId: headId(3),
};

const restoreRequest: RestoreRequest = { ...removeRequest };

const adoptRequest: AdoptRequest = {
  ...guard,
  deviceId: DEVICE_ID,
  progressId: headId(4),
  deviceHeads: [headId(4), headId(5)],
  cfi: 'epubcfi(/6/4!/4/2/1:0)',
};

const acquireRequest: AcquireLeaseRequest = { bookId: BOOK, mode: 'mutation' };
const releaseRequest: ReleaseLeaseRequest = { bookId: BOOK, leaseId: LEASE_ID };
const writeStateRequest: WriteLeasedStateRequest = { leaseId: LEASE_ID, state };

const publicationResult: PublicationResult = {
  bookId: BOOK,
  outcome: { kind: 'applied', revision: 8 },
  entities: [
    { entityKey: 'book', outcome: { kind: 'applied', revision: 8 } },
    { entityKey: 'highlight:' + HIGHLIGHT_ID, outcome: { kind: 'unchanged', revision: 8 } },
  ],
};

const catalogReply: CatalogReply = {
  revision: 12,
  pendingCapture: false,
  items: [
    {
      metadata,
      content: presentContent,
      removed: false,
      recoverability: { kind: 'verified', evidenceId: EVIDENCE_ID },
    },
    {
      metadata: { ...metadata, id: OTHER_BOOK },
      content: absentContent,
      removed: true,
      recoverability: { kind: 'stale' },
    },
    {
      metadata: { ...metadata, id: 'c'.repeat(64) },
      content: absentContent,
      removed: false,
      recoverability: { kind: 'missing' },
    },
  ],
};

function ipc() {
  const created = nativeMaterializationIpc();
  if (!created) throw new Error('adapter unavailable');
  return created;
}

function idbSpy() {
  const open = vi.fn(() => {
    throw new Error('IndexedDB must not be accessed');
  });
  vi.stubGlobal('indexedDB', { open });
  return open;
}

async function rejection(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await promise;
  } catch (error) {
    if (typeof error === 'object' && error !== null) return error as Record<string, unknown>;
    throw new Error('rejection is not a typed error');
  }
  throw new Error('expected a rejection');
}

function assertSanitized(
  error: Record<string, unknown>,
  code: string,
): void {
  expect(error.code).toBe(code);
  expect(error.message).toBe(messageFor(code));
  expect(String(error.message)).not.toContain('SENTINEL');
}

beforeEach(() => {
  host.invoke.mockReset();
  host.isTauri.mockReset().mockReturnValue(true);
  vi.unstubAllGlobals();
});

describe('materialization IPC adapter', () => {
  it('is unavailable in browser preview without invoking native', () => {
    host.isTauri.mockReturnValue(false);
    expect(nativeMaterializationIpc()).toBeUndefined();
    expect(host.invoke).not.toHaveBeenCalled();
  });

  it('round-trips lease, v2 read and leased-write replies with {input} envelopes', async () => {
    const binary = new Uint8Array([0, 1, 127, 255]).buffer;

    host.invoke.mockResolvedValueOnce({ kind: 'acquired', leaseId: LEASE_ID });
    expect(await ipc().acquireBookLease(acquireRequest)).toEqual({
      kind: 'acquired',
      leaseId: LEASE_ID,
    });
    expect(host.invoke).toHaveBeenLastCalledWith('acquire_book_lease', { input: acquireRequest });

    host.invoke.mockResolvedValueOnce({ kind: 'deferred', reason: 'reader-busy' });
    expect(await ipc().acquireBookLease(acquireRequest)).toEqual({
      kind: 'deferred',
      reason: 'reader-busy',
    });

    host.invoke.mockResolvedValueOnce({ kind: 'deferred', reason: 'contention' });
    expect(await ipc().acquireBookLease(acquireRequest)).toEqual({
      kind: 'deferred',
      reason: 'contention',
    });

    host.invoke.mockResolvedValueOnce({ released: true });
    expect(await ipc().releaseBookLease(releaseRequest)).toEqual({ released: true });
    expect(host.invoke).toHaveBeenLastCalledWith('release_book_lease', { input: releaseRequest });

    host.invoke.mockResolvedValueOnce({ released: false });
    expect(await ipc().releaseBookLease(releaseRequest)).toEqual({ released: false });

    host.invoke.mockResolvedValueOnce({ saved: true });
    expect(await ipc().writeLeasedReadingState(writeStateRequest)).toEqual({ saved: true });
    expect(host.invoke).toHaveBeenLastCalledWith('write_leased_reading_state', {
      input: writeStateRequest,
    });

    host.invoke.mockResolvedValueOnce(binary);
    const bytes = await ipc().readPublicationV2({ bookId: BOOK });
    expect(bytes).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(bytes)).toEqual(new Uint8Array([0, 1, 127, 255]));
    expect(host.invoke).toHaveBeenLastCalledWith('read_publication_v2', {
      input: { bookId: BOOK },
    });

    host.invoke.mockResolvedValueOnce(null);
    expect(await ipc().readReadingStateV2({ bookId: BOOK })).toBeNull();
    expect(host.invoke).toHaveBeenLastCalledWith('read_reading_state_v2', {
      input: { bookId: BOOK },
    });

    host.invoke.mockResolvedValueOnce(state);
    expect(await ipc().readReadingStateV2({ bookId: BOOK })).toEqual(state);
  });

  it('decodes the catalog item, report and outcome replies', async () => {
    host.invoke.mockResolvedValueOnce(catalogReply);
    expect(await ipc().listMaterializationCatalog()).toEqual(catalogReply);
    expect(host.invoke).toHaveBeenLastCalledWith('list_materialization_catalog', { input: {} });

    const cases: {
      command: string;
      call: (adapter: ReturnType<typeof ipc>) => Promise<unknown>;
      request: unknown;
      reply: unknown;
    }[] = [
      {
        command: 'apply_sync_publication',
        call: adapter => adapter.applySyncPublication(projectLive),
        request: projectLive,
        reply: publicationResult,
      },
      {
        command: 'resolve_sync_annotation',
        call: adapter => adapter.resolveSyncAnnotation(annotationRequest),
        request: annotationRequest,
        reply: { kind: 'refused', reason: 'stale-review' },
      },
      {
        command: 'install_sync_content',
        call: adapter => adapter.installSyncContent(installRequest),
        request: installRequest,
        reply: { kind: 'applied', revision: 8 },
      },
      {
        command: 'redownload_sync_content',
        call: adapter => adapter.redownloadSyncContent(installRequest),
        request: installRequest,
        reply: { kind: 'unchanged', revision: 9 },
      },
      {
        command: 'verify_sync_recoverability',
        call: adapter => adapter.verifySyncRecoverability(verifyRequest),
        request: verifyRequest,
        reply: { kind: 'refused', reason: 'offline' },
      },
      {
        command: 'evict_sync_content',
        call: adapter => adapter.evictSyncContent(evictRequest),
        request: evictRequest,
        reply: { kind: 'refused', reason: 'only-known-copy' },
      },
      {
        command: 'remove_sync_publication',
        call: adapter => adapter.removeSyncPublication(removeRequest),
        request: removeRequest,
        reply: { kind: 'applied', revision: 10 },
      },
      {
        command: 'restore_sync_publication',
        call: adapter => adapter.restoreSyncPublication(restoreRequest),
        request: restoreRequest,
        reply: { kind: 'applied', revision: 10 },
      },
      {
        command: 'adopt_sync_resume',
        call: adapter => adapter.adoptSyncResume(adoptRequest),
        request: adoptRequest,
        reply: { kind: 'deferred', reason: 'reader-busy' },
      },
    ];

    for (const entry of cases) {
      host.invoke.mockResolvedValueOnce(entry.reply);
      expect(await entry.call(ipc())).toEqual(entry.reply);
      expect(host.invoke).toHaveBeenLastCalledWith(entry.command, { input: entry.request });
    }

    const tombstoneResult: PublicationResult = {
      bookId: BOOK,
      outcome: { kind: 'deferred', reason: 'reader-busy' },
      entities: [],
    };
    host.invoke.mockResolvedValueOnce(tombstoneResult);
    expect(await ipc().applySyncPublication(projectTombstone)).toEqual(tombstoneResult);
  });

  it('maps native rejections to the closed taxonomy and rejects unknown codes', async () => {
    host.invoke.mockRejectedValueOnce({ code: 'contention', message: SENTINEL });
    assertSanitized(await rejection(ipc().evictSyncContent(evictRequest)), 'contention');

    host.invoke.mockRejectedValueOnce({ code: 'invalid-request', message: SENTINEL });
    assertSanitized(
      await rejection(ipc().writeLeasedReadingState(writeStateRequest)),
      'invalid-request',
    );

    host.invoke.mockRejectedValueOnce({ code: 'SENTINEL-code', message: SENTINEL });
    assertSanitized(
      await rejection(ipc().installSyncContent(installRequest)),
      'storage-error',
    );

    host.invoke.mockRejectedValueOnce(SENTINEL);
    assertSanitized(
      await rejection(ipc().readPublicationV2({ bookId: BOOK })),
      'storage-error',
    );
  });

  it('rejects malformed successes, corrupt binary and unknown variants as storage-error', async () => {
    const open = idbSpy();

    const malformed: {
      call: (adapter: ReturnType<typeof ipc>) => Promise<unknown>;
      reply: unknown;
    }[] = [
      { call: adapter => adapter.acquireBookLease(acquireRequest), reply: { kind: 'weird' } },
      { call: adapter => adapter.releaseBookLease(releaseRequest), reply: { released: 'yes' } },
      {
        call: adapter => adapter.writeLeasedReadingState(writeStateRequest),
        reply: { saved: false },
      },
      { call: adapter => adapter.readPublicationV2({ bookId: BOOK }), reply: 'AP+A' },
      {
        call: adapter => adapter.readPublicationV2({ bookId: BOOK }),
        reply: new ArrayBuffer(0),
      },
      {
        call: adapter => adapter.readPublicationV2({ bookId: BOOK }),
        reply: new ArrayBuffer(MAX_PUBLICATION_BYTES + 1),
      },
      {
        call: adapter => adapter.readReadingStateV2({ bookId: BOOK }),
        reply: { ...state, wordsPerMinute: 9999 },
      },
      {
        call: adapter => adapter.readReadingStateV2({ bookId: BOOK }),
        reply: { ...state, cfi: 7, highlights: [] },
      },
      {
        call: adapter => adapter.listMaterializationCatalog(),
        reply: { revision: 0, pendingCapture: false, items: [{ metadata: { ...metadata, id: 'x' }, content: presentContent, removed: false, recoverability: { kind: 'missing' } }] },
      },
      {
        call: adapter => adapter.applySyncPublication(projectLive),
        reply: { ...publicationResult, outcome: { kind: 'refused', reason: 'SENTINEL' } },
      },
      {
        call: adapter => adapter.resolveSyncAnnotation(annotationRequest),
        reply: { kind: 'deferred', reason: 'SENTINEL' },
      },
      {
        call: adapter => adapter.verifySyncRecoverability(verifyRequest),
        reply: { kind: 'applied', revision: -1 },
      },
      {
        call: adapter => adapter.adoptSyncResume(adoptRequest),
        reply: '{"kind":"applied"}',
      },
    ];

    for (const entry of malformed) {
      host.invoke.mockResolvedValueOnce(entry.reply);
      assertSanitized(await rejection(entry.call(ipc())), 'storage-error');
    }
    expect(open).not.toHaveBeenCalled();
  });

  it('validates every request before dispatch with sanitized fixed errors', async () => {
    const open = idbSpy();
    const badRequests: ((adapter: ReturnType<typeof ipc>) => Promise<unknown>)[] = [
      adapter => adapter.acquireBookLease({ bookId: SENTINEL, mode: 'reader' }),
      adapter => adapter.releaseBookLease({ bookId: BOOK, leaseId: 'not-a-uuid' }),
      adapter =>
        adapter.writeLeasedReadingState({
          leaseId: LEASE_ID,
          state: { ...state, wordsPerMinute: 9999, cfi: SENTINEL },
        }),
      adapter => adapter.readPublicationV2({ bookId: 'not-a-fingerprint' }),
      adapter => adapter.readReadingStateV2({ bookId: OTHER_BOOK.toUpperCase() }),
      adapter =>
        adapter.applySyncPublication({ ...projectLive, kind: 'SENTINEL' } as unknown as ProjectRequest),
      adapter =>
        adapter.resolveSyncAnnotation({
          ...annotationRequest,
          reviewedHeads: [headId(1), headId(1)],
          highlightId: HIGHLIGHT_ID,
        }),
      adapter =>
        adapter.installSyncContent({ ...installRequest, encoded: '!!!!' }),
      adapter =>
        adapter.redownloadSyncContent({ ...installRequest, encoded: 'A' }),
      adapter =>
        adapter.verifySyncRecoverability({ ...verifyRequest, runId: 'bad run id' }),
      adapter =>
        adapter.evictSyncContent({
          ...evictRequest,
          expected: { ...expected, removed: 'no' } as unknown as typeof expected,
        }),
      adapter => adapter.removeSyncPublication({ ...removeRequest, operationId: 'bad' }),
      adapter =>
        adapter.adoptSyncResume({ ...adoptRequest, cfi: 42 } as unknown as AdoptRequest),
    ];

    for (const call of badRequests) {
      const error = await rejection(call(ipc()));
      expect(error.code).toBe('invalid-request');
      expect(error.message).toBe(messageFor('invalid-request'));
      expect(String(error.message)).not.toContain('SENTINEL');
    }
    expect(host.invoke).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();

    const manyHeads = heads(129);
    let limitError: Record<string, unknown> | undefined;
    try {
      await ipc().removeSyncPublication({ ...removeRequest, reviewedHeads: manyHeads });
    } catch (error) {
      limitError = error as Record<string, unknown>;
    }
    expect(limitError?.code).toBe('journal-limit');
    expect(String(limitError?.message)).not.toContain('SENTINEL');
    expect(host.invoke).not.toHaveBeenCalled();
  });

  it('reads no publication body for catalog and at most one per lifecycle action', async () => {
    const open = idbSpy();
    host.invoke.mockImplementation(command => {
      if (command === 'list_materialization_catalog') return Promise.resolve(catalogReply);
      if (command === 'read_publication_v2') return Promise.resolve(new Uint8Array([1, 2]).buffer);
      if (command === 'install_sync_content') return Promise.resolve({ kind: 'applied', revision: 8 });
      return Promise.reject({ code: 'storage-error', message: SENTINEL });
    });
    const bodyReads = () =>
      host.invoke.mock.calls.filter(([command]) => command === 'read_publication_v2').length;

    await ipc().listMaterializationCatalog();
    expect(bodyReads()).toBe(0);

    await ipc().readPublicationV2({ bookId: BOOK });
    await ipc().installSyncContent(installRequest);
    expect(bodyReads()).toBe(1);
    expect(open).not.toHaveBeenCalled();
  });
});

describe('legacy journal repository contracts', () => {
  it('keeps the M3 flat envelopes, boolean replies and snapshot decoding', async () => {
    const repository = nativeJournalRepository();
    if (!repository) throw new Error('native repository unavailable');

    host.invoke.mockResolvedValueOnce({ revision: 4, document: null, pending: null });
    await repository.load();
    expect(host.invoke).toHaveBeenLastCalledWith('read_sync_snapshot', { includePending: false });

    host.invoke.mockResolvedValueOnce({ revision: 4, document: null, pending: null });
    host.invoke.mockResolvedValueOnce(true);
    await repository.merge({ version: 2, operations: [] });
    expect(host.invoke).toHaveBeenCalledWith('commit_sync_snapshot', {
      revision: 4,
      document: expect.stringContaining('"version":1'),
      acknowledge: null,
    });

    host.invoke.mockResolvedValueOnce({ revision: 4, document: 'corrupt-json', pending: null });
    assertSanitized(await rejection(repository.listRemoteCatalog()), 'storage-error');

    host.invoke.mockResolvedValueOnce({ revision: '4', document: null, pending: null });
    assertSanitized(await rejection(repository.load()), 'storage-error');
  });
});

describe('native highlight clear adapter', () => {
  const planned = {
    bookId: BOOK, highlights: 1, notes: 1, revision: 7, expected: state,
    document: JSON.stringify({ version: 1 }), tombstones: [headId(9)],
  };
  const clear = () => nativeJournalRepository()!.clearHighlights(planned, LEASE_ID);

  it('sends exactly the contract arguments', async () => {
    host.invoke.mockResolvedValueOnce({ outcome: 'applied', revision: 8 });
    expect(await clear()).toBe(true);
    expect(host.invoke.mock.calls).toStrictEqual([['clear_book_highlights', { input: {
      leaseId: LEASE_ID, bookId: BOOK, revision: 7, expected: state,
      document: planned.document, tombstones: planned.tombstones,
    } }]]);
  });

  it.each(['stale-revision', 'local-divergence', 'contention'])('reports %s as nothing written', async reason => {
    host.invoke.mockResolvedValueOnce({ outcome: 'deferred', reason });
    expect(await clear()).toBe(false);
  });

  it.each([
    null,
    true,
    { outcome: 'applied' },
    { outcome: 'applied', revision: -1 },
    { outcome: 'applied', revision: 1.5 },
    { outcome: 'deferred', reason: SENTINEL },
    { outcome: SENTINEL },
  ])('rejects the malformed reply %#', async reply => {
    host.invoke.mockResolvedValueOnce(reply);
    await expect(clear()).rejects.toMatchObject({ code: 'storage-error', message: messageFor('storage-error') });
  });

  it('keeps a typed native rejection', async () => {
    host.invoke.mockRejectedValueOnce({ code: 'stale-session', message: SENTINEL });
    await expect(clear()).rejects.toMatchObject({ code: 'stale-session', message: messageFor('stale-session') });
  });
});

describe('native library replacement adapter', () => {
  const request = { revision: 7, document: '{"version":1}', keep: [BOOK], source: 'device' as const };
  const replace = () => nativeJournalRepository()!.replaceLibrary(request);

  it('sends exactly the contract arguments and decodes both answers', async () => {
    host.invoke.mockResolvedValueOnce({ outcome: 'applied', revision: 8 });
    expect(await replace()).toEqual({ outcome: 'applied', revision: 8 });
    expect(host.invoke).toHaveBeenLastCalledWith('replace_sync_library', { input: request });
    host.invoke.mockResolvedValueOnce({ outcome: 'deferred', reason: 'reader-busy' });
    expect(await replace()).toEqual({ outcome: 'deferred', reason: 'reader-busy' });
  });

  it.each([null, { outcome: 'applied' }, { outcome: 'deferred', reason: SENTINEL }])('rejects the malformed reply %#', async reply => {
    host.invoke.mockResolvedValueOnce(reply);
    await expect(replace()).rejects.toMatchObject({ code: 'storage-error' });
  });
});
