/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyState, type BookMetadata, type Highlight } from '../model';
import { appendChange, emptyJournal, encodeJournal, type Journal } from './journal';
import {
  outcomeMessage,
  type AcquireLeaseRequest,
  type AdoptRequest,
  type AnnotationRequest,
  type AnnotationReview,
  type EvictRequest,
  type Expected,
  type InstallRequest,
  type LeaseReply,
  type LocatorResolution,
  type LocatorValidator,
  type Outcome,
  type ProjectRequest,
  type PublicationResult,
  type ReleaseLeaseRequest,
  type ReleaseReply,
  type RemoveRequest,
  type RestoreRequest,
  type VerifyRequest,
} from './materialization-contract';
import type { ResumeReviewResult, ResumeSelection } from './resume-review';
import type { RestoreMutationPlan } from './removed-books';
import { ReaderSessionGate } from './inactive-highlights';
import {
  CAPTURE_SETTLEMENT_LIMIT,
  MATERIALIZATION_REFRESH_MESSAGE,
  MaterializationSession,
  type MaterializationSessionPorts,
  type MaterializationSnapshot,
} from './materialization-session';
import { formatMaterialization } from './foreground-status';
import type { CatalogAvailabilityEntry } from './catalog-availability';
import {
  planLifecycleConfirmation,
  type LifecycleAction,
  type LifecycleConfirmationPlan,
} from './content-lifecycle';
import type {
  AcquiredRun,
  ForegroundFinishInput,
  ForegroundFinishResult,
  ForegroundTarget,
} from './foreground-session';
import { SelectedBookMaterializer } from './selected-book';
import { strings } from '../strings';

const nativeHost = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  isTauri: vi.fn<() => boolean>(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: nativeHost.invoke, isTauri: nativeHost.isTauri }));

const BOOK = 'a'.repeat(64);
const LEASE_ID = '11111111-1111-4111-8111-111111111111';
const H1 = '22222222-2222-4222-8222-222222222222';
const H2 = '33333333-3333-4333-8333-333333333333';
const BOOK_KEY = BOOK + '/book';
const H1_KEY = BOOK + '/highlight/' + H1;
const H2_KEY = BOOK + '/highlight/' + H2;
const SENTINEL = 'SENTINEL SELECT * FROM books /home/private/note.epub private note text';

function uuid(index: number): string {
  return `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
}

const localMetadata: BookMetadata = {
  id: BOOK,
  title: 'Local Title',
  author: 'Author',
  filename: 'sample.epub',
};
const remoteMetadata: BookMetadata = {...localMetadata, title: 'Remote Title'};
const originalOne: Highlight = {
  id: H1, cfi: 'epubcfi(/6/2)', section: 0, chapter: 'One', offset: 0,
  text: 'Quote one', note: 'Private note one', createdAt: '2026-12-08',
};
const originalTwo: Highlight = {
  id: H2, cfi: 'epubcfi(/6/2)', section: 1, chapter: 'Two', offset: 4,
  text: 'Quote two', note: 'Private note two', createdAt: '2026-12-08',
};
const editedOne: Highlight = {...originalOne, note: 'Remote one'};
const editedTwo: Highlight = {...originalTwo, note: 'Remote two'};
const secondOne: Highlight = {...originalOne, note: 'Second alternative'};
const localState = {
  id: BOOK, cfi: 'epubcfi(/6/4)',
  highlights: [originalOne, originalTwo], wordsPerMinute: 280,
};
const expected: Expected = {
  metadata: localMetadata,
  state: localState,
  content: {kind: 'present', generation: 1, byteLength: 1024},
  removed: false,
};

function combinedJournal(): Journal {
  let journal = appendChange(
    emptyJournal(),
    {kind: 'book', bookId: BOOK, value: {
      title: localMetadata.title, author: localMetadata.author, filename: localMetadata.filename,
    }},
    uuid(1),
    [],
  );
  journal = appendChange(
    journal,
    {kind: 'highlight', bookId: BOOK, highlightId: H1, value: originalOne},
    uuid(2),
    [],
  );
  journal = appendChange(
    journal,
    {kind: 'highlight', bookId: BOOK, highlightId: H2, value: originalTwo},
    uuid(3),
    [],
  );
  journal = appendChange(
    journal,
    {kind: 'book', bookId: BOOK, value: {
      title: remoteMetadata.title, author: remoteMetadata.author, filename: remoteMetadata.filename,
    }},
    uuid(4),
    [uuid(1)],
  );
  journal = appendChange(
    journal,
    {kind: 'highlight', bookId: BOOK, highlightId: H1, value: editedOne},
    uuid(5),
    [uuid(2)],
  );
  journal = appendChange(
    journal,
    {kind: 'highlight', bookId: BOOK, highlightId: H2, value: editedTwo},
    uuid(6),
    [uuid(3)],
  );
  return journal;
}

function conflictJournal(extraHead = false): Journal {
  let journal = appendChange(
    emptyJournal(),
    {kind: 'book', bookId: BOOK, value: {
      title: localMetadata.title, author: localMetadata.author, filename: localMetadata.filename,
    }},
    uuid(1),
    [],
  );
  journal = appendChange(
    journal,
    {kind: 'highlight', bookId: BOOK, highlightId: H1, value: originalOne},
    uuid(2),
    [],
  );
  journal = appendChange(
    journal,
    {kind: 'highlight', bookId: BOOK, highlightId: H1, value: editedOne},
    uuid(5),
    [uuid(2)],
  );
  journal = appendChange(
    journal,
    {kind: 'highlight', bookId: BOOK, highlightId: H1, value: secondOne},
    uuid(6),
    [uuid(2)],
  );
  if (extraHead) {
    journal = appendChange(
      journal,
      {kind: 'highlight', bookId: BOOK, highlightId: H1, value: {...originalOne, note: 'Third'}},
      uuid(7),
      [uuid(2)],
    );
  }
  return journal;
}

function ambiguousJournal(): Journal {
  return appendChange(
    combinedJournal(),
    {kind: 'highlight', bookId: BOOK, highlightId: H1, value: secondOne},
    uuid(8),
    [uuid(2)],
  );
}

const observedInitial = {
  [BOOK_KEY]: uuid(1),
  [H1_KEY]: uuid(2),
  [H2_KEY]: uuid(3),
};

function snapshot(overrides: Partial<MaterializationSnapshot> = {}): MaterializationSnapshot {
  return {
    revision: 7,
    expected,
    journal: combinedJournal(),
    observed: observedInitial,
    pendingCapture: false,
    ...overrides,
  };
}

function conflictSnapshot(): MaterializationSnapshot {
  return snapshot({
    journal: conflictJournal(),
    expected: {...expected, state: {...emptyState(BOOK), highlights: [originalOne]}},
  });
}

function conflictReview(): AnnotationReview {
  const review = {
    bookId: BOOK,
    revision: 7,
    heads: [uuid(1)],
    expected: {...expected, state: {...emptyState(BOOK), highlights: [originalOne]}},
    highlightId: H1,
    highlightHeads: [uuid(5), uuid(6)],
    alternatives: [
      {
        operationId: uuid(5),
        value: editedOne,
        provenance: {parents: [uuid(2)], declaredCreatedAt: editedOne.createdAt},
      },
      {
        operationId: uuid(6),
        value: secondOne,
        provenance: {parents: [uuid(2)], declaredCreatedAt: secondOne.createdAt},
      },
    ],
  };
  return review;
}

function combinedPublicationResult(): PublicationResult {
  return {
    bookId: BOOK,
    outcome: {kind: 'applied', revision: 8},
    entities: [
      {entityKey: BOOK_KEY, outcome: {kind: 'applied', revision: 8}},
      {entityKey: H1_KEY, outcome: {kind: 'applied', revision: 8}},
      {entityKey: H2_KEY, outcome: {kind: 'applied', revision: 8}},
    ],
  };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

interface FixtureOptions {
  initial?: MaterializationSnapshot;
  applyResult?: PublicationResult;
  resolveOutcome?: Outcome;
}

function fixture(options: FixtureOptions = {}) {
  const gate = new ReaderSessionGate();
  const log: string[] = [];
  const state = {snapshot: clone(options.initial ?? snapshot())};
  const applyResult = options.applyResult ?? combinedPublicationResult();
  const resolveOutcome = options.resolveOutcome ?? {kind: 'applied', revision: 8};
  const leases = {
    acquireBookLease: vi.fn(async (_input: AcquireLeaseRequest): Promise<LeaseReply> => {
      log.push('lease-acquire');
      return {kind: 'acquired', leaseId: LEASE_ID};
    }),
    releaseBookLease: vi.fn(async (_input: ReleaseLeaseRequest): Promise<ReleaseReply> => {
      log.push('lease-release');
      return {released: true};
    }),
  };
  const commands = {
    applySyncPublication: vi.fn(async (_input: ProjectRequest): Promise<PublicationResult> => {
      log.push('apply');
      return clone(applyResult);
    }),
    resolveSyncAnnotation: vi.fn(async (_input: AnnotationRequest): Promise<Outcome> => {
      log.push('resolve');
      return resolveOutcome;
    }),
  };
  const ports = {
    gate,
    leases,
    settleCatalog: vi.fn(async () => {
      log.push('settle');
    }),
    capture: vi.fn(async (maxSnapshots: number) => {
      log.push('capture:' + maxSnapshots);
      return {captured: 0, pending: false};
    }),
    snapshot: vi.fn(async (_bookId: string): Promise<MaterializationSnapshot> => {
      log.push('snapshot');
      return clone(state.snapshot);
    }),
    commands,
    refresh: vi.fn(async (_bookId: string) => {
      log.push('refresh');
    }),
    createId: vi.fn(() => uuid(700)),
  } satisfies MaterializationSessionPorts;
  const session = new MaterializationSession(ports);
  return {session, gate, leases, commands, ports, log, state};
}

describe('foreground projection orchestration', () => {
  it('orders gate, migration, bounded capture, fresh snapshot, combined apply and refresh', async () => {
    const f = fixture();
    const result = await f.session.projectPublication(BOOK);
    expect(f.log).toEqual([
      'lease-acquire',
      'settle',
      'capture:' + CAPTURE_SETTLEMENT_LIMIT,
      'snapshot',
      'apply',
      'refresh',
      'lease-release',
    ]);
    expect(f.leases.acquireBookLease).toHaveBeenCalledWith({bookId: BOOK, mode: 'mutation'});
    expect(f.ports.capture).toHaveBeenCalledWith(CAPTURE_SETTLEMENT_LIMIT);
    expect(f.commands.applySyncPublication).toHaveBeenCalledTimes(1);
    expect(f.ports.refresh).toHaveBeenCalledTimes(1);
    expect(f.ports.refresh).toHaveBeenCalledWith(BOOK);
    expect(result).toEqual({
      kind: 'report',
      report: {reviewedRevision: 7, publications: [combinedPublicationResult()]},
      refresh: {kind: 'refreshed'},
    });
    const request = f.commands.applySyncPublication.mock.calls[0][0];
    expect(request).toMatchObject({
      bookId: BOOK,
      revision: 7,
      expected,
      leaseId: LEASE_ID,
      kind: 'live',
      bookHeadId: uuid(4),
      highlightHeads: [
        {highlightId: H1, operationId: uuid(5)},
        {highlightId: H2, operationId: uuid(6)},
      ],
      nextMetadata: remoteMetadata,
    });
    expect(request.kind).toBe('live');
    if (request.kind === 'live') {
      expect(request.nextState?.cfi).toBe('epubcfi(/6/4)');
      expect(request.nextState?.wordsPerMinute).toBe(280);
      expect(request.nextState?.highlights).toEqual([editedOne, editedTwo]);
    }
    expect(f.leases.releaseBookLease).toHaveBeenCalledWith({bookId: BOOK, leaseId: LEASE_ID});
    expect(f.gate.tryAcquire(BOOK)).not.toBeNull();
  });

  it('treats an empty snapshot outbox as insufficient until migration and capture settle', async () => {
    const f = fixture();
    f.ports.capture.mockResolvedValueOnce({captured: 4, pending: true});
    const result = await f.session.projectPublication(BOOK);
    expect(f.ports.settleCatalog).toHaveBeenCalledTimes(1);
    expect(f.ports.capture).toHaveBeenCalledTimes(1);
    expect(f.ports.settleCatalog.mock.invocationCallOrder[0]).toBeLessThan(
      f.ports.capture.mock.invocationCallOrder[0],
    );
    expect(f.ports.snapshot).not.toHaveBeenCalled();
    expect(f.commands.applySyncPublication).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      kind: 'report',
      report: {
        reviewedRevision: 0,
        publications: [{
          bookId: BOOK,
          outcome: {kind: 'deferred', reason: 'pending-capture'},
        }],
      },
      refresh: {kind: 'not-needed'},
    });
    expect(f.ports.refresh).not.toHaveBeenCalled();
  });

  it('defers capture failure and snapshot pending capture without native or provider work', async () => {
    const captureFailure = fixture();
    captureFailure.ports.capture.mockRejectedValueOnce(new Error(SENTINEL));
    const failed = await captureFailure.session.projectPublication(BOOK);
    expect(failed).toMatchObject({
      kind: 'report',
      report: {
        publications: [{
          outcome: {kind: 'deferred', reason: 'pending-capture'},
        }],
      },
    });
    expect(captureFailure.ports.snapshot).not.toHaveBeenCalled();
    expect(captureFailure.commands.applySyncPublication).not.toHaveBeenCalled();
    expect(JSON.stringify(failed)).not.toContain('SENTINEL');
    expect(captureFailure.gate.tryAcquire(BOOK)).not.toBeNull();

    const pendingSnapshot = fixture({
      initial: snapshot({pendingCapture: true}),
    });
    const pending = await pendingSnapshot.session.projectPublication(BOOK);
    expect(pending).toMatchObject({
      kind: 'report',
      report: {
        reviewedRevision: 7,
        publications: [{
          outcome: {kind: 'deferred', reason: 'pending-capture'},
        }],
      },
    });
    expect(pendingSnapshot.commands.applySyncPublication).not.toHaveBeenCalled();
    expect(pendingSnapshot.ports.refresh).not.toHaveBeenCalled();
  });

  it('maps catalog settlement failure to fixed sanitized outcome copy without touching later ports', async () => {
    const f = fixture();
    f.ports.settleCatalog.mockRejectedValueOnce(new Error(SENTINEL));
    const result = await f.session.projectPublication(BOOK);
    expect(result).toMatchObject({
      kind: 'report',
      report: {publications: [{outcome: {kind: 'refused', reason: 'unavailable'}}]},
    });
    expect(f.ports.capture).not.toHaveBeenCalled();
    expect(f.ports.snapshot).not.toHaveBeenCalled();
    expect(f.commands.applySyncPublication).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('SENTINEL');
    if (result.kind === 'report') {
      expect(outcomeMessage(result.report.publications[0].outcome)).toBe('This action is unavailable.');
    }
  });

  it('reports reader-busy and contention as named deferred outcomes and never applies', async () => {
    const readerBusy = fixture();
    const releaseReader = readerBusy.gate.tryAcquire(BOOK, 'reader');
    if (!releaseReader) throw new Error('Expected reader ownership');
    const busy = await readerBusy.session.projectPublication(BOOK);
    expect(busy).toMatchObject({
      kind: 'report',
      report: {
        reviewedRevision: 0,
        publications: [{bookId: BOOK, outcome: {kind: 'deferred', reason: 'reader-busy'}}],
      },
    });
    expect(readerBusy.leases.acquireBookLease).not.toHaveBeenCalled();
    expect(readerBusy.ports.settleCatalog).not.toHaveBeenCalled();
    expect(readerBusy.commands.applySyncPublication).not.toHaveBeenCalled();
    releaseReader();

    const contention = fixture();
    contention.leases.acquireBookLease.mockResolvedValueOnce({
      kind: 'deferred',
      reason: 'contention',
    });
    const disputed = await contention.session.projectPublication(BOOK);
    expect(disputed).toMatchObject({
      kind: 'report',
      report: {publications: [{outcome: {kind: 'deferred', reason: 'contention'}}]},
    });
    expect(contention.ports.settleCatalog).not.toHaveBeenCalled();
    expect(contention.commands.applySyncPublication).not.toHaveBeenCalled();
    expect(contention.leases.releaseBookLease).not.toHaveBeenCalled();

    const mutationHeld = fixture();
    const releaseMutation = mutationHeld.gate.tryAcquire(BOOK, 'mutation');
    if (!releaseMutation) throw new Error('Expected mutation ownership');
    const blocked = await mutationHeld.session.projectPublication(BOOK);
    expect(blocked).toMatchObject({
      kind: 'report',
      report: {publications: [{outcome: {kind: 'deferred', reason: 'contention'}}]},
    });
    releaseMutation();
  });

  it('defers a whole publication on annotation conflict with every entity named', async () => {
    const f = fixture({initial: snapshot({journal: ambiguousJournal()})});
    const result = await f.session.projectPublication(BOOK);
    expect(result).toMatchObject({
      kind: 'report',
      report: {
        reviewedRevision: 7,
        publications: [{
          bookId: BOOK,
          outcome: {kind: 'deferred', reason: 'annotation-conflict'},
        }],
      },
      refresh: {kind: 'not-needed'},
    });
    if (result.kind !== 'report') throw new Error('Expected a report');
    const publication = result.report.publications[0];
    expect(publication.entities.map(entity => entity.entityKey)).toEqual([
      BOOK_KEY,
      H1_KEY,
      H2_KEY,
    ]);
    expect(publication.entities.every(entity =>
      entity.outcome.kind === 'deferred' && entity.outcome.reason === 'annotation-conflict',
    )).toBe(true);
    expect(f.commands.applySyncPublication).not.toHaveBeenCalled();
    expect(f.ports.refresh).not.toHaveBeenCalled();
  });

  it('keeps the snapshot identical on native storage failure and never retries', async () => {
    const f = fixture();
    const before = JSON.stringify(f.state.snapshot);
    f.commands.applySyncPublication.mockRejectedValueOnce(new Error(SENTINEL));
    const result = await f.session.projectPublication(BOOK);
    expect(f.commands.applySyncPublication).toHaveBeenCalledTimes(1);
    expect(f.ports.refresh).not.toHaveBeenCalled();
    expect(JSON.stringify(f.state.snapshot)).toBe(before);
    expect(result).toMatchObject({
      kind: 'report',
      report: {
        publications: [{
          bookId: BOOK,
          outcome: {kind: 'refused', reason: 'unavailable'},
        }],
      },
      refresh: {kind: 'not-needed'},
    });
    if (result.kind === 'report') {
      expect(result.report.publications[0].entities.every(entity =>
        entity.outcome.kind === 'refused' && entity.outcome.reason === 'unavailable',
      )).toBe(true);
    }
    expect(JSON.stringify(result)).not.toContain('SENTINEL');
    expect(f.gate.tryAcquire(BOOK)).not.toBeNull();
  });

  it('preserves the committed report when post-commit refresh fails and does not replay', async () => {
    const f = fixture();
    f.ports.refresh.mockRejectedValueOnce(new Error(SENTINEL));
    const result = await f.session.projectPublication(BOOK);
    expect(f.commands.applySyncPublication).toHaveBeenCalledTimes(1);
    expect(f.ports.refresh).toHaveBeenCalledTimes(1);
    expect(f.ports.snapshot).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      kind: 'report',
      report: {reviewedRevision: 7, publications: [combinedPublicationResult()]},
      refresh: {kind: 'failed', message: MATERIALIZATION_REFRESH_MESSAGE},
    });
    expect(JSON.stringify(result)).not.toContain('SENTINEL');
    if (result.kind !== 'report') throw new Error('Expected a report');
    const rows = formatMaterialization(result.report);
    expect(rows.find(row => row.row === 'publication')?.status).toBe('applied');
    expect(rows.filter(row => row.row === 'entity').map(row => row.status))
      .toEqual(['applied', 'applied', 'applied']);
  });
});

describe('annotation review load and exact-head confirmation', () => {
  it('loads a complete review through migration, capture and a fresh snapshot without commands', async () => {
    const f = fixture({initial: conflictSnapshot()});
    const review = await f.session.loadAnnotationReview(BOOK, H1);
    expect(review).toEqual(conflictReview());
    expect(f.log).toEqual([
      'lease-acquire',
      'settle',
      'capture:' + CAPTURE_SETTLEMENT_LIMIT,
      'snapshot',
      'lease-release',
    ]);
    expect(f.commands.applySyncPublication).not.toHaveBeenCalled();
    expect(f.commands.resolveSyncAnnotation).not.toHaveBeenCalled();
    expect(f.ports.refresh).not.toHaveBeenCalled();
  });

  it('returns a deferred outcome when capture is pending and never exposes review notes', async () => {
    const f = fixture({initial: conflictSnapshot()});
    f.ports.capture.mockResolvedValueOnce({captured: 1, pending: true});
    const result = await f.session.loadAnnotationReview(BOOK, H1);
    expect(result).toEqual({kind: 'deferred', reason: 'pending-capture'});
    expect(f.ports.snapshot).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('Private note');
  });

  it('refuses removed publications without exposing note, anchor or quote text', async () => {
    const f = fixture({
      initial: conflictSnapshot(),
    });
    f.state.snapshot = {
      ...f.state.snapshot,
      expected: {...conflictSnapshot().expected, removed: true},
    };
    const result = await f.session.loadAnnotationReview(BOOK, H1);
    expect(result).toEqual({kind: 'refused', reason: 'removed'});
    expect(JSON.stringify(result)).not.toContain('Private note');
    expect(JSON.stringify(result)).not.toContain('epubcfi');
    expect(f.commands.resolveSyncAnnotation).not.toHaveBeenCalled();
  });

  it('consumes the review before awaiting, sends exact revision/heads/value and refreshes', async () => {
    const f = fixture({initial: conflictSnapshot()});
    const review = await f.session.loadAnnotationReview(BOOK, H1);
    if (typeof review !== 'object' || !('highlightId' in review)) {
      throw new Error('Expected annotation review');
    }
    f.log.length = 0;

    let releaseAcquire!: (reply: LeaseReply) => void;
    const pendingAcquire = new Promise<LeaseReply>(resolve => {
      releaseAcquire = resolve;
    });
    f.leases.acquireBookLease.mockImplementationOnce(() => {
      f.log.push('lease-acquire');
      return pendingAcquire;
    });

    const first = f.session.confirmAnnotationResolution({review, value: editedOne});
    const second = await f.session.confirmAnnotationResolution({review, value: editedOne});
    expect(second).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'stale-review'},
      refresh: {kind: 'not-needed'},
    });
    expect(f.commands.resolveSyncAnnotation).not.toHaveBeenCalled();

    releaseAcquire({kind: 'acquired', leaseId: LEASE_ID});
    const confirmed = await first;
    expect(f.commands.resolveSyncAnnotation).toHaveBeenCalledTimes(1);
    const request = f.commands.resolveSyncAnnotation.mock.calls[0][0];
    expect(request).toMatchObject({
      bookId: BOOK,
      revision: 7,
      expected: review.expected,
      leaseId: LEASE_ID,
      bookHeads: [uuid(1)],
      highlightId: H1,
      reviewedHeads: [uuid(5), uuid(6)],
      resolution: {operationId: uuid(700), value: editedOne},
    });
    expect(confirmed).toEqual({
      kind: 'outcome',
      outcome: {kind: 'applied', revision: 8},
      refresh: {kind: 'refreshed'},
    });
    expect(f.ports.refresh).toHaveBeenCalledWith(BOOK);
    expect(f.log).toEqual([
      'lease-acquire',
      'settle',
      'capture:' + CAPTURE_SETTLEMENT_LIMIT,
      'snapshot',
      'resolve',
      'refresh',
      'lease-release',
    ]);
    expect(f.gate.tryAcquire(BOOK)).not.toBeNull();
  });

  it('refuses changed revision or head sets as stale-review and requires a fresh review', async () => {
    for (const mutation of ['revision', 'heads', 'mutated-review'] as const) {
      const f = fixture({initial: conflictSnapshot()});
      const review = await f.session.loadAnnotationReview(BOOK, H1);
      if (typeof review !== 'object' || !('highlightId' in review)) {
        throw new Error('Expected annotation review');
      }
      if (mutation === 'revision') {
        f.state.snapshot = {...f.state.snapshot, revision: 8};
      } else if (mutation === 'heads') {
        f.state.snapshot = {...f.state.snapshot, journal: conflictJournal(true)};
      } else {
        review.revision = 8;
      }
      const stale = await f.session.confirmAnnotationResolution({review, value: editedOne});
      expect(stale, mutation).toEqual({
        kind: 'outcome',
        outcome: {kind: 'refused', reason: 'stale-review'},
        refresh: {kind: 'not-needed'},
      });
      expect(f.commands.resolveSyncAnnotation, mutation).not.toHaveBeenCalled();
      expect(f.ports.refresh, mutation).not.toHaveBeenCalled();
      const fresh = await f.session.loadAnnotationReview(BOOK, H1);
      if (typeof fresh !== 'object' || !('highlightId' in fresh)) {
        throw new Error('Expected fresh annotation review');
      }
      if (mutation === 'revision') {
        expect(fresh.revision).toBe(8);
      }
      const replay = await f.session.confirmAnnotationResolution({review, value: editedOne});
      expect(replay, mutation).toEqual({
        kind: 'outcome',
        outcome: {kind: 'refused', reason: 'stale-review'},
        refresh: {kind: 'not-needed'},
      });
      expect(f.commands.resolveSyncAnnotation, mutation).toHaveBeenCalledTimes(0);
    }
  });

  it('ignores late review loads and pre-dispatch confirmations invalidated by dismiss', async () => {
    const loading = fixture({initial: conflictSnapshot()});
    let resolveSnapshot!: (value: MaterializationSnapshot) => void;
    const pendingSnapshot = new Promise<MaterializationSnapshot>(resolve => {
      resolveSnapshot = resolve;
    });
    loading.ports.snapshot.mockImplementationOnce(async () => {
      loading.log.push('snapshot');
      return pendingSnapshot;
    });
    const load = loading.session.loadAnnotationReview(BOOK, H1);
    await vi.waitFor(() => expect(loading.ports.snapshot).toHaveBeenCalled());
    loading.session.dismiss();
    resolveSnapshot(conflictSnapshot());
    expect(await load).toEqual({kind: 'refused', reason: 'cancelled'});

    const confirming = fixture({initial: conflictSnapshot()});
    const review = await confirming.session.loadAnnotationReview(BOOK, H1);
    if (typeof review !== 'object' || !('highlightId' in review)) {
      throw new Error('Expected annotation review');
    }
    let resolveCapture!: (value: {captured: number; pending: boolean}) => void;
    const pendingCapture = new Promise<{captured: number; pending: boolean}>(resolve => {
      resolveCapture = resolve;
    });
    confirming.ports.capture.mockImplementationOnce(async (maxSnapshots: number) => {
      confirming.log.push('capture:' + maxSnapshots);
      return pendingCapture;
    });
    const confirm = confirming.session.confirmAnnotationResolution({review, value: editedOne});
    await vi.waitFor(() => expect(confirming.ports.capture).toHaveBeenCalledTimes(2));
    confirming.session.dismiss();
    resolveCapture({captured: 0, pending: false});
    expect(await confirm).toEqual({kind: 'ignored'});
    expect(confirming.commands.resolveSyncAnnotation).not.toHaveBeenCalled();
    expect(confirming.gate.tryAcquire(BOOK)).not.toBeNull();
  });

  it('preserves a committed annotation outcome when flow changes or refresh fails', async () => {
    const f = fixture({initial: conflictSnapshot()});
    const review = await f.session.loadAnnotationReview(BOOK, H1);
    if (typeof review !== 'object' || !('highlightId' in review)) {
      throw new Error('Expected annotation review');
    }
    let resolveResolution!: (value: Outcome) => void;
    const pendingResolution = new Promise<Outcome>(resolve => {
      resolveResolution = resolve;
    });
    f.commands.resolveSyncAnnotation.mockImplementationOnce(async () => {
      f.log.push('resolve');
      return pendingResolution;
    });
    f.ports.refresh.mockRejectedValueOnce(new Error(SENTINEL));
    const confirm = f.session.confirmAnnotationResolution({review, value: editedOne});
    await vi.waitFor(() => expect(f.commands.resolveSyncAnnotation).toHaveBeenCalled());
    f.session.dismiss();
    resolveResolution({kind: 'applied', revision: 8});
    const result = await confirm;
    expect(result).toEqual({
      kind: 'outcome',
      outcome: {kind: 'applied', revision: 8},
      refresh: {kind: 'failed', message: MATERIALIZATION_REFRESH_MESSAGE},
    });
    expect(f.commands.resolveSyncAnnotation).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain('SENTINEL');
  });

  it('maps native annotation failures to fixed sanitized outcome copy without retry', async () => {
    const f = fixture({initial: conflictSnapshot()});
    const review = await f.session.loadAnnotationReview(BOOK, H1);
    if (typeof review !== 'object' || !('highlightId' in review)) {
      throw new Error('Expected annotation review');
    }
    f.commands.resolveSyncAnnotation.mockRejectedValueOnce(new Error(SENTINEL));
    const result = await f.session.confirmAnnotationResolution({review, value: editedOne});
    expect(result).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'unavailable'},
      refresh: {kind: 'not-needed'},
    });
    expect(f.commands.resolveSyncAnnotation).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain('SENTINEL');
  });
});

describe('materialization-session boundaries', () => {
  it('has no runtime Svelte, Tauri, SQLite, provider, peer or scheduler dependency', () => {
    const source = readFileSync(new URL('./materialization-session.ts', import.meta.url), 'utf8');
    const statements = source.match(/^(?:import|export)\s[^;]*;$/gm) ?? [];
    const runtime: string[] = [];
    for (const statement of statements) {
      if (/^(?:import|export)\s+type\b/.test(statement)) continue;
      const from = statement.match(/\bfrom\s+['"]([^'"]+)['"]/);
      if (from) {
        runtime.push(from[1] as string);
        continue;
      }
      const sideEffect = statement.match(/^import\s+['"]([^'"]+)['"]\s*;$/);
      if (sideEffect) runtime.push(sideEffect[1] as string);
    }
    expect(runtime.filter(specifier =>
      /svelte|@tauri-apps|sqlite|provider-session|native-repository|native-http|publication-providers|indexeddb|selected-book|foreground-session|coordinator/i
        .test(specifier),
    )).toEqual([]);
    expect(/\bfetch\s*\(|\binvoke\s*\(/i.test(source)).toBe(false);
    expect(/\bset(?:Interval|Timeout)\s*\(/.test(source)).toBe(false);
  });
});

const EVIDENCE_ID = '44444444-4444-4444-8444-444444444444';
const HEAD_ONE = uuid(1);
const HEAD_TWO = uuid(2);
const FOREGROUND_RUN = 'foreground-42';
const FOREGROUND_DESTINATION = 'https://example.test/dav';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolved, rejected) => {
    resolve = resolved;
    reject = rejected;
  });
  return {promise, resolve, reject};
}

function lifecycleEntry(
  overrides: Partial<CatalogAvailabilityEntry> = {},
): CatalogAvailabilityEntry {
  return {
    bookId: BOOK,
    status: 'live',
    versions: [{operationId: HEAD_ONE, metadata: localMetadata}],
    observedOperation: HEAD_ONE,
    local: 'native',
    localMetadata,
    content: {kind: 'present', generation: 1, byteLength: 1024},
    removed: false,
    recoverability: {kind: 'verified', evidenceId: EVIDENCE_ID},
    pendingCapture: false,
    canOpen: true,
    canRequestDownload: false,
    transfer: {
      kind: 'none',
      reason: 'unavailable',
      message: 'This action is unavailable.',
    },
    ...overrides,
  };
}

function lifecyclePlan(
  action: LifecycleAction,
  entry: CatalogAvailabilityEntry = lifecycleEntry(),
  expectedForPlan: Expected = expected,
): LifecycleConfirmationPlan {
  const decision = planLifecycleConfirmation(action, {
    entry,
    revision: 7,
    expected: expectedForPlan,
    origin: 'import',
  });
  if (decision.kind !== 'confirm') throw new Error('Expected a confirmation plan');
  return decision.plan;
}

function remoteOnlyPlan(): LifecycleConfirmationPlan {
  const entry = lifecycleEntry({
    status: 'live',
    versions: [{operationId: HEAD_ONE, metadata: localMetadata}],
    observedOperation: null,
    local: 'absent',
    localMetadata: null,
    content: {kind: 'absent', generation: null},
    recoverability: {kind: 'missing'},
  });
  return lifecyclePlan('download', entry, {
    metadata: null,
    state: null,
    content: null,
    removed: false,
  });
}

function redownloadPlan(): LifecycleConfirmationPlan {
  const entry = lifecycleEntry({
    observedOperation: HEAD_ONE,
    content: {kind: 'absent', generation: 2},
    recoverability: {kind: 'missing'},
  });
  return lifecyclePlan('redownload', entry, {
    ...expected,
    content: {kind: 'absent', generation: 2},
  });
}

function foregroundTicket(requestId: string): AcquiredRun {
  return {
    requestId,
    runId: FOREGROUND_RUN,
    provider: {kind: 'webdav', session: 1, destination: FOREGROUND_DESTINATION},
    scope: {configurationId: 'configuration-1', kind: 'webdav', destination: FOREGROUND_DESTINATION},
    lastSuccess: null,
  };
}

interface LifecycleFixtureOptions {
  initial?: MaterializationSnapshot;
  capture?: {captured: number; pending: boolean};
  leaseReply?: LeaseReply;
}

function lifecycleFixture(options: LifecycleFixtureOptions = {}) {
  const gate = new ReaderSessionGate();
  const log: string[] = [];
  const state = {snapshot: clone(options.initial ?? snapshot())};
  const leases = {
    acquireBookLease: vi.fn(async (_input: AcquireLeaseRequest): Promise<LeaseReply> => {
      log.push('lease-acquire');
      return options.leaseReply ?? {kind: 'acquired', leaseId: LEASE_ID};
    }),
    releaseBookLease: vi.fn(async (_input: ReleaseLeaseRequest): Promise<ReleaseReply> => {
      log.push('lease-release');
      return {released: true};
    }),
  };
  const commands = {
    applySyncPublication: vi.fn(async (_input: ProjectRequest): Promise<PublicationResult> => {
      log.push('apply');
      return combinedPublicationResult();
    }),
    resolveSyncAnnotation: vi.fn(async (_input: AnnotationRequest): Promise<Outcome> => {
      log.push('resolve');
      return {kind: 'applied', revision: 8};
    }),
    installSyncContent: vi.fn(async (_input: InstallRequest): Promise<Outcome> => {
      log.push('install');
      return {kind: 'applied', revision: 8};
    }),
    redownloadSyncContent: vi.fn(async (_input: InstallRequest): Promise<Outcome> => {
      log.push('redownload');
      return {kind: 'applied', revision: 8};
    }),
    verifySyncRecoverability: vi.fn(async (input: VerifyRequest): Promise<Outcome> => {
      log.push('verify');
      return {kind: 'applied', revision: input.revision};
    }),
    evictSyncContent: vi.fn(async (_input: EvictRequest): Promise<Outcome> => {
      log.push('evict');
      return {kind: 'applied', revision: 8};
    }),
    removeSyncPublication: vi.fn(async (_input: RemoveRequest): Promise<Outcome> => {
      log.push('remove');
      return {kind: 'applied', revision: 8};
    }),
    restoreSyncPublication: vi.fn(async (_input: RestoreRequest): Promise<Outcome> => {
      log.push('restore');
      return {kind: 'applied', revision: 8};
    }),
  };
  const foreground = {
    acquisition: {
      acquire: vi.fn(async (requestId: string): Promise<AcquiredRun> => {
        log.push('acquire-session:' + requestId);
        return foregroundTicket(requestId);
      }),
    },
    cancellation: {
      cancel: vi.fn(async (target: ForegroundTarget): Promise<{cancelRequested: boolean}> => {
        log.push('cancel-session:' + ('runId' in target ? target.runId : target.requestId));
        return {cancelRequested: true};
      }),
    },
    finalization: {
      finish: vi.fn(async (input: ForegroundFinishInput): Promise<ForegroundFinishResult> => {
        log.push('finish-session:' + input.terminal);
        if (input.terminal === 'reconciled') {
          return {
            terminal: 'reconciled',
            lastSuccess: {
              scope: {
                configurationId: 'configuration-1',
                kind: 'webdav',
                destination: FOREGROUND_DESTINATION,
              },
              completedAt: '2026-12-14T00:00:00Z',
            },
          };
        }
        return {terminal: input.terminal};
      }),
    },
    nextRequestId: vi.fn(() => '7'),
  };
  const ports = {
    gate,
    leases,
    settleCatalog: vi.fn(async () => {
      log.push('settle');
    }),
    capture: vi.fn(async (maxSnapshots: number) => {
      log.push('capture:' + maxSnapshots);
      return options.capture ?? {captured: 0, pending: false};
    }),
    snapshot: vi.fn(async (_bookId: string): Promise<MaterializationSnapshot> => {
      log.push('snapshot');
      return clone(state.snapshot);
    }),
    commands,
    refresh: vi.fn(async (_bookId: string) => {
      log.push('refresh');
    }),
    transfer: undefined,
    foreground,
    createId: vi.fn(() => uuid(700)),
  } satisfies MaterializationSessionPorts;
  const session = new MaterializationSession(ports);
  return {session, gate, leases, commands, foreground, ports, log, state};
}

function epubBytes(): ArrayBuffer {
  const data = zipSync({
    mimetype: [strToU8('application/epub+zip'), {level: 0}],
    'META-INF/container.xml': strToU8('<container/>'),
  });
  return new Uint8Array(data).buffer;
}

async function epubIdentity(bytes: ArrayBuffer): Promise<string> {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    byte => byte.toString(16).padStart(2, '0'),
  ).join('');
}

async function transferFixture(kind: 'download' | 'redownload') {
  const bytes = epubBytes();
  const id = await epubIdentity(bytes);
  const metadata: BookMetadata = {id, title: 'Book', author: 'Author', filename: 'book.epub'};
  const local = kind === 'redownload' ? metadata : undefined;
  const log: string[] = [];
  const gate = new ReaderSessionGate();
  const leases = {
    acquireBookLease: vi.fn(async (_input: AcquireLeaseRequest): Promise<LeaseReply> => {
      log.push('lease-acquire');
      return {kind: 'acquired', leaseId: LEASE_ID};
    }),
    releaseBookLease: vi.fn(async (_input: ReleaseLeaseRequest): Promise<ReleaseReply> => {
      log.push('lease-release');
      return {released: true};
    }),
  };
  const read = vi.fn(async (_id: string): Promise<ArrayBuffer | null> => {
    log.push('read');
    return bytes;
  });
  const catalog = {
    getMetadata: vi.fn(async (_bookId: string) => {
      log.push('catalog');
      return local;
    }),
  };
  const unusedJournal = {
    downloadBook: vi.fn(async () => null),
  };
  const transferCommands = {
    installSyncContent: vi.fn(async (_input: InstallRequest): Promise<Outcome> => {
      log.push('install');
      return {kind: 'applied', revision: 8};
    }),
    redownloadSyncContent: vi.fn(async (_input: InstallRequest): Promise<Outcome> => {
      log.push('redownload');
      return {kind: 'applied', revision: 8};
    }),
  };
  const materializer = new SelectedBookMaterializer(
    gate,
    catalog,
    unusedJournal,
    read,
    {leases, transfer: transferCommands, retained: catalog},
  );
  const commands = {
    applySyncPublication: vi.fn(async (_input: ProjectRequest): Promise<PublicationResult> =>
      combinedPublicationResult()),
    resolveSyncAnnotation: vi.fn(async (_input: AnnotationRequest): Promise<Outcome> =>
      ({kind: 'applied', revision: 8})),
    installSyncContent: transferCommands.installSyncContent,
    redownloadSyncContent: transferCommands.redownloadSyncContent,
  };
  const refresh = vi.fn(async (_bookId: string) => {
    log.push('refresh');
  });
  const ports = {
    gate,
    leases,
    settleCatalog: vi.fn(async () => {}),
    capture: vi.fn(async () => ({captured: 0, pending: false})),
    snapshot: vi.fn(async () => snapshot()),
    commands,
    refresh,
    transfer: {transfer: (confirmation: Parameters<SelectedBookMaterializer['transfer']>[0]) =>
      materializer.transfer(confirmation)},
    createId: vi.fn(() => uuid(700)),
  } satisfies MaterializationSessionPorts;
  const session = new MaterializationSession(ports);
  const plan = kind === 'download'
    ? (() => {
        const entry = lifecycleEntry({
          bookId: id,
          versions: [{operationId: HEAD_ONE, metadata}],
          observedOperation: null,
          local: 'absent',
          localMetadata: null,
          content: {kind: 'absent', generation: null},
          recoverability: {kind: 'missing'},
        });
        return lifecyclePlan('download', entry, {
          metadata: null,
          state: null,
          content: null,
          removed: false,
        });
      })()
    : (() => {
        const entry = lifecycleEntry({
          bookId: id,
          versions: [{operationId: HEAD_ONE, metadata}],
          observedOperation: HEAD_ONE,
          localMetadata: metadata,
          content: {kind: 'absent', generation: 2},
          recoverability: {kind: 'missing'},
        });
        return lifecyclePlan('redownload', entry, {
          metadata,
          state: null,
          content: {kind: 'absent', generation: 2},
          removed: false,
        });
      })();
  return {
    id, metadata, gate, leases, read, catalog, transferCommands, commands,
    refresh, session, plan, log,
  };
}

describe('lifecycle confirmation and transfer orchestration', () => {
  it('sends one verified body only after confirmation and consumes the confirmation once', async () => {
    const f = await transferFixture('download');
    expect(f.read).not.toHaveBeenCalled();
    expect(f.leases.acquireBookLease).not.toHaveBeenCalled();
    expect(f.transferCommands.installSyncContent).not.toHaveBeenCalled();

    const result = await f.session.confirmLifecycle({plan: f.plan});
    expect(f.log).toEqual([
      'lease-acquire',
      'catalog',
      'read',
      'install',
      'lease-release',
      'refresh',
    ]);
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.transferCommands.installSyncContent).toHaveBeenCalledTimes(1);
    const request = f.transferCommands.installSyncContent.mock.calls[0][0];
    expect(request).toMatchObject({
      bookId: f.id,
      revision: 7,
      leaseId: LEASE_ID,
      bookHeadId: HEAD_ONE,
    });
    expect(result).toEqual({
      kind: 'outcome',
      outcome: {kind: 'applied', revision: 8},
      refresh: {kind: 'refreshed'},
    });

    const replay = await f.session.confirmLifecycle({plan: f.plan});
    expect(replay).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'stale-review'},
      refresh: {kind: 'not-needed'},
    });
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.transferCommands.installSyncContent).toHaveBeenCalledTimes(1);
  });

  it('never dispatches install after pre-dispatch cancel, offline, timeout or preflight failure', async () => {
    const cancelled = await transferFixture('download');
    const pendingBytes = deferred<ArrayBuffer | null>();
    cancelled.read.mockImplementationOnce(async () => {
      cancelled.log.push('read');
      return pendingBytes.promise;
    });
    const first = cancelled.session.confirmLifecycle({plan: cancelled.plan});
    await vi.waitFor(() => expect(cancelled.read).toHaveBeenCalledTimes(1));
    cancelled.session.dismiss();
    pendingBytes.resolve(epubBytes());
    expect(await first).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'cancelled'},
      refresh: {kind: 'not-needed'},
    });
    expect(cancelled.transferCommands.installSyncContent).not.toHaveBeenCalled();
    expect(cancelled.read).toHaveBeenCalledTimes(1);

    const offline = await transferFixture('download');
    offline.read.mockRejectedValueOnce(Object.assign(new Error(SENTINEL), {code: 'offline'}));
    expect(await offline.session.confirmLifecycle({plan: offline.plan})).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'offline'},
      refresh: {kind: 'not-needed'},
    });
    expect(offline.transferCommands.installSyncContent).not.toHaveBeenCalled();
    expect(offline.read).toHaveBeenCalledTimes(1);

    const timedOut = await transferFixture('download');
    timedOut.read.mockRejectedValueOnce(Object.assign(new Error(SENTINEL), {code: 'timed-out'}));
    expect(await timedOut.session.confirmLifecycle({plan: timedOut.plan})).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'unavailable'},
      refresh: {kind: 'not-needed'},
    });
    expect(timedOut.transferCommands.installSyncContent).not.toHaveBeenCalled();
    expect(timedOut.read).toHaveBeenCalledTimes(1);

    const corrupt = await transferFixture('download');
    corrupt.read.mockResolvedValueOnce(new Uint8Array([1, 2, 3]).buffer);
    expect(await corrupt.session.confirmLifecycle({plan: corrupt.plan})).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'unsupported-content'},
      refresh: {kind: 'not-needed'},
    });
    expect(corrupt.transferCommands.installSyncContent).not.toHaveBeenCalled();
    expect(corrupt.read).toHaveBeenCalledTimes(1);
  });

  it('drives redownload through the same bounded path and preserves commit across cancel or refresh failure', async () => {
    const f = await transferFixture('redownload');
    const dispatch = deferred<Outcome>();
    f.transferCommands.redownloadSyncContent.mockImplementationOnce(async () => {
      f.log.push('redownload');
      return dispatch.promise;
    });
    f.refresh.mockRejectedValueOnce(new Error(SENTINEL));
    const confirming = f.session.confirmLifecycle({plan: f.plan});
    await vi.waitFor(() => expect(f.transferCommands.redownloadSyncContent).toHaveBeenCalledTimes(1));
    const duplicate = await f.session.confirmLifecycle({plan: f.plan});
    expect(duplicate).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'stale-review'},
      refresh: {kind: 'not-needed'},
    });
    f.session.dismiss();
    dispatch.resolve({kind: 'applied', revision: 8});
    const result = await confirming;
    expect(result).toEqual({
      kind: 'outcome',
      outcome: {kind: 'applied', revision: 8},
      refresh: {kind: 'failed', message: MATERIALIZATION_REFRESH_MESSAGE},
    });
    expect(f.transferCommands.redownloadSyncContent).toHaveBeenCalledTimes(1);
    expect(f.transferCommands.installSyncContent).not.toHaveBeenCalled();
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain('SENTINEL');
    expect(f.gate.tryAcquire(f.id)).not.toBeNull();
  });
});

describe('verify-copy foreground ticket orchestration', () => {
  it('acquires a ticket, sends its runId and finalizes deferred after committed evidence', async () => {
    const f = lifecycleFixture();
    const plan = lifecyclePlan('verify-copy');
    expect(f.foreground.acquisition.acquire).not.toHaveBeenCalled();
    expect(f.commands.verifySyncRecoverability).not.toHaveBeenCalled();
    const result = await f.session.confirmLifecycle({plan});
    expect(f.log).toEqual([
      'acquire-session:7',
      'verify',
      'finish-session:deferred',
      'refresh',
    ]);
    expect(f.foreground.nextRequestId).toHaveBeenCalledTimes(1);
    expect(f.foreground.acquisition.acquire).toHaveBeenCalledWith('7');
    expect(f.commands.verifySyncRecoverability).toHaveBeenCalledWith({
      bookId: BOOK,
      revision: 7,
      bookHeadId: HEAD_ONE,
      runId: FOREGROUND_RUN,
    });
    expect(f.foreground.finalization.finish).toHaveBeenCalledTimes(1);
    const finishRequest = f.foreground.finalization.finish.mock.calls[0][0];
    expect(finishRequest).toEqual({runId: FOREGROUND_RUN, terminal: 'deferred'});
    expect(finishRequest.terminal).not.toBe('reconciled');
    expect(result).toEqual({
      kind: 'outcome',
      outcome: {kind: 'applied', revision: 7},
      refresh: {kind: 'refreshed'},
    });
    expect(f.leases.acquireBookLease).not.toHaveBeenCalled();
  });

  it('routes cancellation of a pending admission by requestId and a pending verification by runId', async () => {
    const acquirePending = lifecycleFixture();
    const acquisition = deferred<AcquiredRun>();
    acquirePending.foreground.acquisition.acquire.mockImplementationOnce(async () => {
      acquirePending.log.push('acquire-session:7');
      return acquisition.promise;
    });
    const first = acquirePending.session.confirmLifecycle({plan: lifecyclePlan('verify-copy')});
    await vi.waitFor(() =>
      expect(acquirePending.foreground.acquisition.acquire).toHaveBeenCalledTimes(1));
    acquirePending.session.dismiss();
    await vi.waitFor(() =>
      expect(acquirePending.foreground.cancellation.cancel).toHaveBeenCalledWith({requestId: '7'}));
    acquisition.resolve(foregroundTicket('7'));
    expect(await first).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'cancelled'},
      refresh: {kind: 'not-needed'},
    });
    expect(acquirePending.commands.verifySyncRecoverability).not.toHaveBeenCalled();
    expect(acquirePending.foreground.finalization.finish).toHaveBeenCalledWith({
      runId: FOREGROUND_RUN,
      terminal: 'cancelled',
    });

    const verifyPending = lifecycleFixture();
    const verification = deferred<Outcome>();
    verifyPending.commands.verifySyncRecoverability.mockImplementationOnce(async () => {
      verifyPending.log.push('verify');
      return verification.promise;
    });
    const second = verifyPending.session.confirmLifecycle({plan: lifecyclePlan('verify-copy')});
    await vi.waitFor(() =>
      expect(verifyPending.commands.verifySyncRecoverability).toHaveBeenCalledTimes(1));
    expect(verifyPending.foreground.finalization.finish).not.toHaveBeenCalled();
    verifyPending.session.dismiss();
    await vi.waitFor(() =>
      expect(verifyPending.foreground.cancellation.cancel)
        .toHaveBeenCalledWith({runId: FOREGROUND_RUN}));
    verification.resolve({kind: 'refused', reason: 'cancelled'});
    expect(await second).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'cancelled'},
      refresh: {kind: 'not-needed'},
    });
    expect(verifyPending.foreground.finalization.finish).toHaveBeenCalledWith({
      runId: FOREGROUND_RUN,
      terminal: 'cancelled',
    });
    expect(verifyPending.commands.verifySyncRecoverability).toHaveBeenCalledTimes(1);
    expect(verifyPending.ports.refresh).not.toHaveBeenCalled();
  });

  it('finalizes failed on error and deferred on ordinary verification refusal', async () => {
    const failed = lifecycleFixture();
    failed.commands.verifySyncRecoverability.mockRejectedValueOnce(
      Object.assign(new Error(SENTINEL), {code: 'timed-out'}),
    );
    const errorResult = await failed.session.confirmLifecycle({plan: lifecyclePlan('verify-copy')});
    expect(errorResult).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'unavailable'},
      refresh: {kind: 'not-needed'},
    });
    expect(failed.foreground.finalization.finish).toHaveBeenCalledWith({
      runId: FOREGROUND_RUN,
      terminal: 'failed',
    });
    expect(failed.commands.verifySyncRecoverability).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(errorResult)).not.toContain('SENTINEL');
    expect(failed.ports.refresh).not.toHaveBeenCalled();

    const stale = lifecycleFixture();
    stale.commands.verifySyncRecoverability.mockRejectedValueOnce(
      Object.assign(new Error(SENTINEL), {code: 'stale-session'}),
    );
    expect(await stale.session.confirmLifecycle({plan: lifecyclePlan('verify-copy')}))
      .toEqual({
        kind: 'outcome',
        outcome: {kind: 'refused', reason: 'stale-review'},
        refresh: {kind: 'not-needed'},
      });
    expect(stale.foreground.finalization.finish).toHaveBeenCalledWith({
      runId: FOREGROUND_RUN,
      terminal: 'failed',
    });

    const offline = lifecycleFixture();
    offline.commands.verifySyncRecoverability.mockResolvedValueOnce({
      kind: 'refused',
      reason: 'offline',
    });
    expect(await offline.session.confirmLifecycle({plan: lifecyclePlan('verify-copy')}))
      .toEqual({
        kind: 'outcome',
        outcome: {kind: 'refused', reason: 'offline'},
        refresh: {kind: 'not-needed'},
      });
    expect(offline.foreground.finalization.finish).toHaveBeenCalledWith({
      runId: FOREGROUND_RUN,
      terminal: 'deferred',
    });
  });

  it('keeps committed evidence applied when cancellation arrives after commit', async () => {
    const f = lifecycleFixture();
    const verification = deferred<Outcome>();
    f.commands.verifySyncRecoverability.mockImplementationOnce(async () => {
      f.log.push('verify');
      return verification.promise;
    });
    const confirming = f.session.confirmLifecycle({plan: lifecyclePlan('verify-copy')});
    await vi.waitFor(() => expect(f.commands.verifySyncRecoverability).toHaveBeenCalledTimes(1));
    f.session.dismiss();
    await vi.waitFor(() =>
      expect(f.foreground.cancellation.cancel).toHaveBeenCalledWith({runId: FOREGROUND_RUN}));
    verification.resolve({kind: 'applied', revision: 7});
    const result = await confirming;
    expect(result).toEqual({
      kind: 'outcome',
      outcome: {kind: 'applied', revision: 7},
      refresh: {kind: 'refreshed'},
    });
    expect(f.foreground.finalization.finish).toHaveBeenCalledWith({
      runId: FOREGROUND_RUN,
      terminal: 'deferred',
    });
    expect(f.foreground.finalization.finish.mock.calls[0][0].terminal).not.toBe('reconciled');
    expect(f.commands.verifySyncRecoverability).toHaveBeenCalledTimes(1);
  });
});

describe('eviction and global removal orchestration', () => {
  it('uses distinct confirmations and sends exact guarded eviction and removal requests', async () => {
    const eviction = lifecycleFixture();
    const evictPlan = lifecyclePlan('evict');
    const removalCopy = lifecyclePlan('remove');
    expect(evictPlan.consequence).toBe(strings.lifecycleEvictBody);
    expect(removalCopy.consequence).toBe(strings.removeBody);
    expect(evictPlan.consequence).not.toBe(removalCopy.consequence);
    expect(evictPlan.title).not.toBe(removalCopy.title);
    expect(evictPlan.consequence).toContain('copy in the sync folder is not deleted');
    expect(removalCopy.title).toContain('on all devices');
    expect(removalCopy.title).toMatch(/^Remove “.+” from the library/);
    expect(removalCopy.consequence).toContain('You can restore it');
    expect(evictPlan.siblingControl).toEqual({
      placement: 'outside-row-open-control',
      siblingOfOpen: true,
      mutuallyExclusiveWith: 'remove',
    });
    const evictResult = await eviction.session.confirmLifecycle({plan: evictPlan});
    expect(eviction.log).toEqual([
      'lease-acquire',
      'settle',
      'capture:' + CAPTURE_SETTLEMENT_LIMIT,
      'snapshot',
      'evict',
      'refresh',
      'lease-release',
    ]);
    expect(eviction.commands.evictSyncContent).toHaveBeenCalledWith({
      bookId: BOOK,
      revision: 7,
      expected,
      leaseId: LEASE_ID,
      evidenceId: EVIDENCE_ID,
    });
    expect(evictResult).toEqual({
      kind: 'outcome',
      outcome: {kind: 'applied', revision: 8},
      refresh: {kind: 'refreshed'},
    });

    const removal = lifecycleFixture();
    const multiHeadEntry = lifecycleEntry({
      status: 'conflict',
      versions: [
        {operationId: HEAD_ONE, metadata: localMetadata},
        {operationId: HEAD_TWO, metadata: localMetadata},
      ],
      observedOperation: HEAD_ONE,
    });
    const removePlan = lifecyclePlan('remove', multiHeadEntry);
    expect(removePlan.exactHeads).toEqual([HEAD_ONE, HEAD_TWO]);
    expect(removePlan.request.command).toBe('remove_sync_publication');
    if (removePlan.request.command !== 'remove_sync_publication') throw new Error('Expected removal');
    expect(removePlan.request.reviewedHeads).toEqual([HEAD_ONE, HEAD_TWO]);
    const removeResult = await removal.session.confirmLifecycle({plan: removePlan});
    expect(removal.commands.removeSyncPublication).toHaveBeenCalledWith({
      bookId: BOOK,
      revision: 7,
      expected,
      leaseId: LEASE_ID,
      reviewedHeads: [HEAD_ONE, HEAD_TWO],
      operationId: uuid(700),
    });
    expect(removeResult).toEqual({
      kind: 'outcome',
      outcome: {kind: 'applied', revision: 8},
      refresh: {kind: 'refreshed'},
    });
    expect(removal.commands.evictSyncContent).not.toHaveBeenCalled();
    expect(eviction.commands.removeSyncPublication).not.toHaveBeenCalled();
  });

  it('never invents a zero-head UI removal and refuses stale reviews before dispatch', async () => {
    const zeroHead = lifecycleFixture();
    const valid = lifecyclePlan('remove');
    const invalid = {
      ...valid,
      exactHeads: [],
      request: {...valid.request, reviewedHeads: []},
    } as unknown as LifecycleConfirmationPlan;
    expect(await zeroHead.session.confirmLifecycle({plan: invalid})).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'invalid-selection'},
      refresh: {kind: 'not-needed'},
    });
    expect(zeroHead.leases.acquireBookLease).not.toHaveBeenCalled();
    expect(zeroHead.commands.removeSyncPublication).not.toHaveBeenCalled();

    const staleEvict = lifecycleFixture({initial: snapshot({revision: 8})});
    expect(await staleEvict.session.confirmLifecycle({plan: lifecyclePlan('evict')})).toEqual({
      kind: 'outcome',
      outcome: {kind: 'deferred', reason: 'stale-revision'},
      refresh: {kind: 'not-needed'},
    });
    expect(staleEvict.commands.evictSyncContent).not.toHaveBeenCalled();
    expect(staleEvict.leases.releaseBookLease).toHaveBeenCalledTimes(1);

    const staleRemove = lifecycleFixture({initial: snapshot({revision: 8})});
    expect(await staleRemove.session.confirmLifecycle({plan: lifecyclePlan('remove')})).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'stale-review'},
      refresh: {kind: 'not-needed'},
    });
    expect(staleRemove.commands.removeSyncPublication).not.toHaveBeenCalled();
    expect(staleRemove.leases.releaseBookLease).toHaveBeenCalledTimes(1);
  });

  it('maps recoverability, contention and pending-capture outcomes to fixed closed reasons', async () => {
    for (const reason of [
      'only-known-copy',
      'not-recoverable',
      'evidence-stale',
    ] as const) {
      const f = lifecycleFixture();
      f.commands.evictSyncContent.mockResolvedValueOnce({kind: 'refused', reason});
      const result = await f.session.confirmLifecycle({plan: lifecyclePlan('evict')});
      expect(result).toEqual({
        kind: 'outcome',
        outcome: {kind: 'refused', reason},
        refresh: {kind: 'not-needed'},
      });
      if (result.kind === 'outcome') {
        expect(outcomeMessage(result.outcome)).toBe(
          {
            'only-known-copy': 'This may be the only copy. Keep it on this device.',
            'not-recoverable': 'No verified remote copy is recorded. Keep the local copy.',
            'evidence-stale': 'Remote-copy verification is out of date. Verify again.',
          }[reason],
        );
      }
      expect(f.commands.evictSyncContent).toHaveBeenCalledTimes(1);
    }

    const staleRemove = lifecycleFixture();
    staleRemove.commands.removeSyncPublication.mockResolvedValueOnce({
      kind: 'refused',
      reason: 'stale-review',
    });
    expect(await staleRemove.session.confirmLifecycle({plan: lifecyclePlan('remove')})).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'stale-review'},
      refresh: {kind: 'not-needed'},
    });

    const pending = lifecycleFixture({capture: {captured: 2, pending: true}});
    expect(await pending.session.confirmLifecycle({plan: lifecyclePlan('evict')})).toEqual({
      kind: 'outcome',
      outcome: {kind: 'deferred', reason: 'pending-capture'},
      refresh: {kind: 'not-needed'},
    });
    expect(pending.commands.evictSyncContent).not.toHaveBeenCalled();

    const busy = lifecycleFixture();
    const releaseReader = busy.gate.tryAcquire(BOOK, 'reader');
    if (!releaseReader) throw new Error('Expected reader ownership');
    expect(await busy.session.confirmLifecycle({plan: lifecyclePlan('evict')})).toEqual({
      kind: 'outcome',
      outcome: {kind: 'deferred', reason: 'reader-busy'},
      refresh: {kind: 'not-needed'},
    });
    expect(busy.leases.acquireBookLease).not.toHaveBeenCalled();
    expect(busy.commands.evictSyncContent).not.toHaveBeenCalled();
    releaseReader();

    const contended = lifecycleFixture({leaseReply: {kind: 'deferred', reason: 'contention'}});
    expect(await contended.session.confirmLifecycle({plan: lifecyclePlan('evict')})).toEqual({
      kind: 'outcome',
      outcome: {kind: 'deferred', reason: 'contention'},
      refresh: {kind: 'not-needed'},
    });
    expect(contended.ports.settleCatalog).not.toHaveBeenCalled();
    expect(contended.commands.evictSyncContent).not.toHaveBeenCalled();
    expect(contended.leases.releaseBookLease).not.toHaveBeenCalled();
  });

  it('preserves committed outcomes across late dismissal and refresh failure without replay', async () => {
    const f = lifecycleFixture();
    const dispatch = deferred<Outcome>();
    f.commands.evictSyncContent.mockImplementationOnce(async () => {
      f.log.push('evict');
      return dispatch.promise;
    });
    f.ports.refresh.mockRejectedValueOnce(new Error(SENTINEL));
    const plan = lifecyclePlan('evict');
    const confirming = f.session.confirmLifecycle({plan});
    await vi.waitFor(() => expect(f.commands.evictSyncContent).toHaveBeenCalledTimes(1));
    const duplicate = await f.session.confirmLifecycle({plan});
    expect(duplicate).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'stale-review'},
      refresh: {kind: 'not-needed'},
    });
    f.session.dismiss();
    dispatch.resolve({kind: 'applied', revision: 8});
    const result = await confirming;
    expect(result).toEqual({
      kind: 'outcome',
      outcome: {kind: 'applied', revision: 8},
      refresh: {kind: 'failed', message: MATERIALIZATION_REFRESH_MESSAGE},
    });
    expect(f.commands.evictSyncContent).toHaveBeenCalledTimes(1);
    expect(f.leases.releaseBookLease).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain('SENTINEL');
    expect(f.gate.tryAcquire(BOOK)).not.toBeNull();
    expect(f.ports.transfer).toBeUndefined();
    expect(f.foreground.acquisition.acquire).not.toHaveBeenCalled();
  });

  it('dismisses a late guarded confirmation before dispatch without calling commands', async () => {
    const f = lifecycleFixture();
    const capture = deferred<{captured: number; pending: boolean}>();
    f.ports.capture.mockImplementationOnce(async () => capture.promise);
    const confirming = f.session.confirmLifecycle({plan: lifecyclePlan('remove')});
    await vi.waitFor(() => expect(f.ports.capture).toHaveBeenCalledTimes(1));
    f.session.dismiss();
    capture.resolve({captured: 0, pending: false});
    expect(await confirming).toEqual({kind: 'ignored'});
    expect(f.commands.removeSyncPublication).not.toHaveBeenCalled();
    expect(f.leases.releaseBookLease).toHaveBeenCalledTimes(1);
  });
});

const RESUME_LOCAL_DEVICE = uuid(1007);
const RESUME_DEVICE_A = uuid(1100);
const RESUME_DEVICE_B = uuid(1200);
const RESUME_DEVICE_C = uuid(1300);
const RESUME_BOOK_HEAD = uuid(1000);
const RESUME_A_ROOT = uuid(1001);
const RESUME_A_ONE = uuid(1002);
const RESUME_A_TWO = uuid(1003);
const RESUME_B_NULL = uuid(1004);
const RESUME_B_USABLE = uuid(1005);
const RESUME_C_MALFORMED = uuid(1006);
const RESUME_LOCAL_HEAD = uuid(1007);
const RESUME_CFI_LOCAL = 'epubcfi(/6/4)';
const RESUME_CFI_A = 'epubcfi(/6/4!/4/2/1:5)';
const RESUME_CFI_A2 = 'epubcfi(/6/4!/4/2/1:9)';
const RESUME_CFI_B = 'epubcfi(/6/6!/4/2/1:0)';

function resumeJournal(bookId: string, localCfi: string): Journal {
  let journal = appendChange(
    emptyJournal(),
    {kind: 'book', bookId, value: {
      title: 'Resume Book', author: 'Author', filename: 'resume.epub',
    }},
    RESUME_BOOK_HEAD,
    [],
  );
  journal = appendChange(
    journal,
    {kind: 'progress', bookId, deviceId: RESUME_DEVICE_A, value: {
      cfi: 'epubcfi(/6/4)', wordsPerMinute: 200, readAt: '2026-11-01T10:00:00Z',
    }},
    RESUME_A_ROOT,
    [],
  );
  journal = appendChange(
    journal,
    {kind: 'progress', bookId, deviceId: RESUME_DEVICE_A, value: {
      cfi: RESUME_CFI_A, wordsPerMinute: 240, readAt: '2026-12-01T10:00:00Z',
    }},
    RESUME_A_ONE,
    [RESUME_A_ROOT],
  );
  journal = appendChange(
    journal,
    {kind: 'progress', bookId, deviceId: RESUME_DEVICE_A, value: {
      cfi: RESUME_CFI_A2, wordsPerMinute: 260, readAt: '2026-12-03T10:00:00Z',
    }},
    RESUME_A_TWO,
    [RESUME_A_ROOT],
  );
  journal = appendChange(
    journal,
    {kind: 'progress', bookId, deviceId: RESUME_DEVICE_B, value: {
      cfi: null, wordsPerMinute: 210, readAt: '2026-12-02T10:00:00Z',
    }},
    RESUME_B_NULL,
    [],
  );
  journal = appendChange(
    journal,
    {kind: 'progress', bookId, deviceId: RESUME_DEVICE_B, value: {
      cfi: RESUME_CFI_B, wordsPerMinute: 230, readAt: '2026-12-04T10:00:00Z',
    }},
    RESUME_B_USABLE,
    [],
  );
  journal = appendChange(
    journal,
    {kind: 'progress', bookId, deviceId: RESUME_DEVICE_C, value: {
      cfi: 'not-a-cfi', wordsPerMinute: 250, readAt: '2026-12-05T10:00:00Z',
    }},
    RESUME_C_MALFORMED,
    [],
  );
  journal = appendChange(
    journal,
    {kind: 'progress', bookId, deviceId: RESUME_LOCAL_DEVICE, value: {
      cfi: localCfi, wordsPerMinute: 280, readAt: '2026-12-06T10:00:00Z',
    }},
    RESUME_LOCAL_HEAD,
    [],
  );
  return journal;
}

interface ResumeFixtureOptions {
  fraction?: number;
  localCfi?: string;
  absentState?: boolean;
  adoptOutcome?: Outcome;
  resolve?: (bytes: ArrayBuffer, cfi: string) => Promise<LocatorResolution>;
  currentRevision?: number;
}

async function resumeFixture(options: ResumeFixtureOptions = {}) {
  const bytes = epubBytes();
  const id = await epubIdentity(bytes);
  const meta: BookMetadata = {
    id, title: 'Resume Book', author: 'Author', filename: 'resume.epub',
  };
  const localCfi = options.localCfi ?? RESUME_CFI_LOCAL;
  const journal = resumeJournal(id, localCfi);
  const localStateForBook = options.absentState
    ? null
    : {
        id,
        cfi: localCfi,
        highlights: [clone(originalOne), clone(originalTwo)],
        wordsPerMinute: 280,
        ...(options.fraction !== undefined && {fraction: options.fraction}),
      };
  const expectedForBook: Expected = {
    metadata: meta,
    state: localStateForBook,
    content: {kind: 'present', generation: 1, byteLength: bytes.byteLength},
    removed: false,
  };
  const initial: MaterializationSnapshot = {
    revision: options.currentRevision ?? 7,
    expected: expectedForBook,
    journal,
    observed: {
      [id + '/book']: RESUME_BOOK_HEAD,
      [id + '/progress/' + RESUME_LOCAL_DEVICE]: RESUME_LOCAL_HEAD,
    },
    pendingCapture: false,
  };
  const gate = new ReaderSessionGate();
  const log: string[] = [];
  const state = {snapshot: clone(initial)};
  const leases = {
    acquireBookLease: vi.fn(async (_input: AcquireLeaseRequest): Promise<LeaseReply> => {
      log.push('lease-acquire');
      return {kind: 'acquired', leaseId: LEASE_ID};
    }),
    releaseBookLease: vi.fn(async (_input: ReleaseLeaseRequest): Promise<ReleaseReply> => {
      log.push('lease-release');
      return {released: true};
    }),
  };
  const commands = {
    applySyncPublication: vi.fn(async (_input: ProjectRequest): Promise<PublicationResult> =>
      combinedPublicationResult()),
    resolveSyncAnnotation: vi.fn(async (_input: AnnotationRequest): Promise<Outcome> =>
      ({kind: 'applied', revision: 8})),
    adoptSyncResume: vi.fn(async (_input: AdoptRequest): Promise<Outcome> => {
      log.push('adopt');
      return options.adoptOutcome ?? {kind: 'applied', revision: 8};
    }),
  };
  const resolveLocator = vi.fn(
    async (inputBytes: ArrayBuffer, cfi: string): Promise<LocatorResolution> => {
      log.push('resolve');
      if (options.resolve) return options.resolve(inputBytes, cfi);
      return {kind: 'resolved', cfi};
    },
  );
  const destroy = vi.fn(() => {
    log.push('destroy');
  });
  const validator: LocatorValidator = {resolveLocator, destroy};
  const createLocator = vi.fn(() => {
    log.push('create-locator');
    return validator;
  });
  const readBody = vi.fn(async (_bookId: string): Promise<ArrayBuffer | null> => {
    log.push('read-body');
    return bytes;
  });
  const ports = {
    gate,
    leases,
    settleCatalog: vi.fn(async () => {
      log.push('settle');
    }),
    capture: vi.fn(async (maxSnapshots: number) => {
      log.push('capture:' + maxSnapshots);
      return {captured: 0, pending: false};
    }),
    snapshot: vi.fn(async (_bookId: string): Promise<MaterializationSnapshot> => {
      log.push('snapshot');
      return clone(state.snapshot);
    }),
    commands,
    refresh: vi.fn(async (_bookId: string) => {
      log.push('refresh');
    }),
    resume: {
      localDeviceId: vi.fn(async () => RESUME_LOCAL_DEVICE),
      readBody,
      createLocator,
    },
    createId: vi.fn(() => uuid(1700)),
  } satisfies MaterializationSessionPorts;
  const session = new MaterializationSession(ports);
  return {
    id, meta, bytes, journal, localCfi, gate, leases, commands, ports, log, state,
    validator, resolveLocator, destroy, createLocator, readBody, session,
  };
}

function reviewFrom(result: ResumeReviewResult | Outcome): ResumeReviewResult {
  if (typeof result !== 'object' || !('review' in result)) {
    throw new Error('Expected a resume review result');
  }
  return result;
}

function selectionFor(result: ResumeReviewResult, operationId: string): ResumeSelection {
  const candidate = result.review.candidates.find(item => item.operationId === operationId);
  if (!candidate) throw new Error('Expected a displayed candidate');
  return {
    deviceId: candidate.deviceId,
    progressId: candidate.operationId,
    deviceHeads: [...candidate.deviceHeads],
    cfi: candidate.cfi,
  };
}

describe('resume review load and adoption orchestration', () => {
  it('keeps the stored fraction in the retained review so an unchanged book still adopts', async () => {
    const f = await resumeFixture({fraction: 0.4});
    const loaded = reviewFrom(await f.session.loadResumeReview(f.id));
    expect(loaded.review.expected.state?.fraction).toBe(0.4);

    const result = await f.session.confirmResumeAdoption({
      review: loaded.review,
      selection: selectionFor(loaded, RESUME_A_TWO),
    });

    expect(result).toMatchObject({kind: 'outcome', outcome: {kind: 'applied'}});
    expect(f.commands.adoptSyncResume.mock.calls[0]?.[0].expected.state?.fraction).toBe(0.4);
  });

  it('loads a complete network-free review with unusable head facts, keep-local and no preselection', async () => {
    const f = await resumeFixture();
    const loaded = await f.session.loadResumeReview(f.id);
    const result = reviewFrom(loaded);
    expect(result.deviceHeads).toEqual([
      {deviceId: RESUME_DEVICE_A, heads: [RESUME_A_ONE, RESUME_A_TWO]},
      {deviceId: RESUME_DEVICE_B, heads: [RESUME_B_NULL, RESUME_B_USABLE]},
      {deviceId: RESUME_DEVICE_C, heads: [RESUME_C_MALFORMED]},
      {deviceId: RESUME_LOCAL_DEVICE, heads: [RESUME_LOCAL_HEAD]},
    ]);
    expect(result.keepLocal).toEqual({deviceId: RESUME_LOCAL_DEVICE, cfi: RESUME_CFI_LOCAL});
    // This device read last, so nothing is asked; the facts stay complete.
    expect(result.offer).toBe('none');
    expect(result.review).toMatchObject({
      bookId: f.id,
      revision: 7,
      heads: [RESUME_BOOK_HEAD],
      localDeviceId: RESUME_LOCAL_DEVICE,
      localCfi: RESUME_CFI_LOCAL,
    });
    expect(result.review.candidates).toEqual(expect.arrayContaining([
      {
        deviceId: RESUME_DEVICE_A,
        operationId: RESUME_A_ONE,
        deviceHeads: [RESUME_A_ONE, RESUME_A_TWO],
        cfi: RESUME_CFI_A,
        declaredReadAt: '2026-12-01T10:00:00Z',
        fraction: null,
      },
      {
        deviceId: RESUME_DEVICE_B,
        operationId: RESUME_B_USABLE,
        deviceHeads: [RESUME_B_NULL, RESUME_B_USABLE],
        cfi: RESUME_CFI_B,
        declaredReadAt: '2026-12-04T10:00:00Z',
        fraction: null,
      },
    ]));
    expect(result.review.candidates.some(candidate => candidate.deviceId === RESUME_DEVICE_C))
      .toBe(false);
    expect(Object.values(result.review)).not.toContain('selected');
    expect(Object.hasOwn(result.review, 'selected')).toBe(false);
    expect(Object.hasOwn(result.review, 'preselected')).toBe(false);
    expect(f.log).toEqual([
      'lease-acquire',
      'settle',
      'capture:' + CAPTURE_SETTLEMENT_LIMIT,
      'snapshot',
      'lease-release',
    ]);
    expect(f.commands.adoptSyncResume).not.toHaveBeenCalled();
    expect(f.readBody).not.toHaveBeenCalled();
    expect(f.createLocator).not.toHaveBeenCalled();
    expect(f.ports.refresh).not.toHaveBeenCalled();
    expect(f.gate.tryAcquire(f.id)).not.toBeNull();
  });

  it('treats a changed candidate fraction as a stale review and copies the fraction', async () => {
    const f = await resumeFixture();
    const loaded = reviewFrom(await f.session.loadResumeReview(f.id));
    const forged = structuredClone(loaded.review);
    forged.candidates[0].fraction = 0.9;
    expect(await f.session.confirmResumeAdoption({
      review: forged,
      selection: selectionFor(loaded, RESUME_A_TWO),
    })).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'stale-review'},
      refresh: {kind: 'not-needed'},
    });
    expect(f.commands.adoptSyncResume).not.toHaveBeenCalled();
  });

  it('defers pending capture and refuses removed publications without later ports', async () => {
    const pending = await resumeFixture();
    pending.ports.capture.mockResolvedValueOnce({captured: 2, pending: true});
    expect(await pending.session.loadResumeReview(pending.id))
      .toEqual({kind: 'deferred', reason: 'pending-capture'});
    expect(pending.ports.settleCatalog).toHaveBeenCalledTimes(1);
    expect(pending.ports.settleCatalog.mock.invocationCallOrder[0]).toBeLessThan(
      pending.ports.capture.mock.invocationCallOrder[0],
    );
    expect(pending.ports.snapshot).not.toHaveBeenCalled();
    expect(pending.readBody).not.toHaveBeenCalled();

    const removed = await resumeFixture();
    removed.state.snapshot = {
      ...removed.state.snapshot,
      expected: {...removed.state.snapshot.expected, removed: true},
    };
    expect(await removed.session.loadResumeReview(removed.id))
      .toEqual({kind: 'refused', reason: 'removed'});
    expect(removed.readBody).not.toHaveBeenCalled();
    expect(removed.commands.adoptSyncResume).not.toHaveBeenCalled();
  });

  it('resolves exact CFI offline under mutation lease, destroys before release and preserves local facts', async () => {
    const f = await resumeFixture();
    const loaded = reviewFrom(await f.session.loadResumeReview(f.id));
    const selection = selectionFor(loaded, RESUME_A_ONE);
    f.log.length = 0;
    f.leases.acquireBookLease.mockClear();
    f.leases.releaseBookLease.mockClear();

    const result = await f.session.confirmResumeAdoption({
      review: loaded.review,
      selection,
    });
    expect(result).toMatchObject({
      kind: 'outcome',
      outcome: {kind: 'applied', revision: 8},
      refresh: {kind: 'refreshed'},
    });
    if (result.kind !== 'outcome') throw new Error('Expected an outcome');
    expect(result.adopted).toEqual({
      nextState: {
        id: f.id,
        cfi: RESUME_CFI_A,
        highlights: [originalOne, originalTwo],
        wordsPerMinute: 280,
      },
      nextRevision: 8,
      staging: {
        kind: 'ordinary-capture',
        immediateOperation: null,
        laterCaptureParent: RESUME_LOCAL_HEAD,
      },
    });
    expect(f.log).toEqual([
      'lease-acquire',
      'settle',
      'capture:' + CAPTURE_SETTLEMENT_LIMIT,
      'snapshot',
      'read-body',
      'create-locator',
      'resolve',
      'destroy',
      'adopt',
      'refresh',
      'lease-release',
    ]);
    expect(f.log.indexOf('destroy')).toBeLessThan(f.log.indexOf('lease-release'));
    expect(f.readBody).toHaveBeenCalledTimes(1);
    expect(f.readBody).toHaveBeenCalledWith(f.id);
    expect(f.createLocator).toHaveBeenCalledTimes(1);
    expect(f.resolveLocator).toHaveBeenCalledWith(f.bytes, RESUME_CFI_A);
    expect(f.destroy).toHaveBeenCalledTimes(1);
    expect(f.commands.adoptSyncResume).toHaveBeenCalledTimes(1);
    const request = f.commands.adoptSyncResume.mock.calls[0][0];
    expect(request).toEqual({
      bookId: f.id,
      revision: 7,
      expected: loaded.review.expected,
      leaseId: LEASE_ID,
      deviceId: RESUME_DEVICE_A,
      progressId: RESUME_A_ONE,
      deviceHeads: [RESUME_A_ONE, RESUME_A_TWO],
      cfi: RESUME_CFI_A,
    });
    expect(Object.keys(request).sort()).toEqual([
      'bookId', 'cfi', 'deviceHeads', 'deviceId', 'expected', 'leaseId', 'progressId', 'revision',
    ]);
    expect(f.ports.refresh).toHaveBeenCalledWith(f.id);
    expect(f.gate.tryAcquire(f.id)).not.toBeNull();

    const replay = await f.session.confirmResumeAdoption({
      review: loaded.review,
      selection,
    });
    expect(replay).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'stale-review'},
      refresh: {kind: 'not-needed'},
    });
    expect(f.commands.adoptSyncResume).toHaveBeenCalledTimes(1);
    expect(f.readBody).toHaveBeenCalledTimes(1);
  });

  it('returns unchanged without body or staging and permits 225 only for canonical absent state', async () => {
    const unchanged = await resumeFixture({localCfi: RESUME_CFI_A});
    const loaded = reviewFrom(await unchanged.session.loadResumeReview(unchanged.id));
    const selection = selectionFor(loaded, RESUME_A_ONE);
    const result = await unchanged.session.confirmResumeAdoption({
      review: loaded.review,
      selection,
    });
    expect(result).toEqual({
      kind: 'outcome',
      outcome: {kind: 'unchanged', revision: 7},
      refresh: {kind: 'not-needed'},
    });
    expect(result).not.toHaveProperty('adopted');
    expect(unchanged.readBody).not.toHaveBeenCalled();
    expect(unchanged.createLocator).not.toHaveBeenCalled();
    expect(unchanged.commands.adoptSyncResume).not.toHaveBeenCalled();
    expect(unchanged.ports.refresh).not.toHaveBeenCalled();
    expect(unchanged.log).toContain('lease-release');

    const absent = await resumeFixture({absentState: true});
    const absentReview = reviewFrom(await absent.session.loadResumeReview(absent.id));
    const absentSelection = selectionFor(absentReview, RESUME_A_ONE);
    const adopted = await absent.session.confirmResumeAdoption({
      review: absentReview.review,
      selection: absentSelection,
    });
    expect(adopted).toMatchObject({
      kind: 'outcome',
      outcome: {kind: 'applied', revision: 8},
      adopted: {
        nextState: {
          id: absent.id,
          cfi: RESUME_CFI_A,
          highlights: [],
          wordsPerMinute: 225,
        },
        staging: {
          kind: 'ordinary-capture',
          immediateOperation: null,
          laterCaptureParent: RESUME_LOCAL_HEAD,
        },
      },
    });
    expect(absent.ports.settleCatalog).toHaveBeenCalledTimes(2);
    expect(absent.ports.settleCatalog.mock.invocationCallOrder.at(-1))
      .toBeLessThan(absent.ports.snapshot.mock.invocationCallOrder.at(-1) as number);
    expect(absent.commands.adoptSyncResume.mock.calls[0][0].expected.state).toBeNull();
  });

  it('awaits pending resolution, checks the flow token and destroys without dispatch or retry', async () => {
    const f = await resumeFixture();
    const loaded = reviewFrom(await f.session.loadResumeReview(f.id));
    const selection = selectionFor(loaded, RESUME_A_ONE);
    f.log.length = 0;
    let generation = 1;
    const flow = {
      generation: () => generation,
      isCurrent: (value: number) => value === generation,
    };
    const pending = deferred<LocatorResolution>();
    f.resolveLocator.mockImplementationOnce(async () => {
      f.log.push('resolve');
      return pending.promise;
    });
    const confirming = f.session.confirmResumeAdoption({
      review: loaded.review,
      selection,
      flow,
    });
    await vi.waitFor(() => expect(f.resolveLocator).toHaveBeenCalledTimes(1));
    generation = 2;
    pending.resolve({kind: 'resolved', cfi: RESUME_CFI_A});
    const result = await confirming;
    expect(result).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'cancelled'},
      refresh: {kind: 'not-needed'},
    });
    expect(f.commands.adoptSyncResume).not.toHaveBeenCalled();
    expect(f.readBody).toHaveBeenCalledTimes(1);
    expect(f.destroy).toHaveBeenCalledTimes(1);
    expect(f.log.indexOf('destroy')).toBeLessThan(f.log.indexOf('lease-release'));
    expect(f.ports.refresh).not.toHaveBeenCalled();
    expect(f.validator).not.toHaveProperty('cancel');
    expect(f.gate.tryAcquire(f.id)).not.toBeNull();
  });

  it('refuses invalid, unavailable or mismatched locators and absent/mismatched bytes without adoption', async () => {
    const cases: {
      name: string;
      arrange: (f: Awaited<ReturnType<typeof resumeFixture>>) => void;
      expected: Outcome;
      createsLocator: boolean;
      readsBody: boolean;
    }[] = [
      {
        name: 'invalid target',
        arrange: f => {
          f.resolveLocator.mockResolvedValueOnce({kind: 'invalid'});
        },
        expected: {kind: 'refused', reason: 'invalid-locator'},
        createsLocator: true,
        readsBody: true,
      },
      {
        name: 'unavailable resolver',
        arrange: f => {
          f.resolveLocator.mockResolvedValueOnce({kind: 'unavailable'});
        },
        expected: {kind: 'refused', reason: 'unavailable'},
        createsLocator: true,
        readsBody: true,
      },
      {
        name: 'different returned locator',
        arrange: f => {
          f.resolveLocator.mockResolvedValueOnce({kind: 'resolved', cfi: RESUME_CFI_A2});
        },
        expected: {kind: 'refused', reason: 'invalid-locator'},
        createsLocator: true,
        readsBody: true,
      },
      {
        name: 'thrown resolver failure',
        arrange: f => {
          f.resolveLocator.mockRejectedValueOnce(new Error(SENTINEL));
        },
        expected: {kind: 'refused', reason: 'unavailable'},
        createsLocator: true,
        readsBody: true,
      },
      {
        name: 'absent body',
        arrange: f => {
          f.readBody.mockResolvedValueOnce(null);
        },
        expected: {kind: 'refused', reason: 'content-absent'},
        createsLocator: false,
        readsBody: true,
      },
      {
        name: 'mismatched body',
        arrange: f => {
          f.readBody.mockResolvedValueOnce(new Uint8Array([1, 2, 3]).buffer);
        },
        expected: {kind: 'refused', reason: 'unsupported-content'},
        createsLocator: false,
        readsBody: true,
      },
    ];
    for (const testCase of cases) {
      const f = await resumeFixture();
      const loaded = reviewFrom(await f.session.loadResumeReview(f.id));
      const selection = selectionFor(loaded, RESUME_A_ONE);
      testCase.arrange(f);
      f.log.length = 0;
      f.leases.releaseBookLease.mockClear();
      const before = JSON.stringify(f.state.snapshot);
      const result = await f.session.confirmResumeAdoption({
        review: loaded.review,
        selection,
      });
      expect(result, testCase.name).toEqual({
        kind: 'outcome',
        outcome: testCase.expected,
        refresh: {kind: 'not-needed'},
      });
      expect(JSON.stringify(result), testCase.name).not.toContain('SENTINEL');
      expect(f.commands.adoptSyncResume, testCase.name).not.toHaveBeenCalled();
      expect(f.ports.refresh, testCase.name).not.toHaveBeenCalled();
      expect(f.readBody, testCase.name).toHaveBeenCalledTimes(testCase.readsBody ? 1 : 0);
      expect(f.createLocator, testCase.name).toHaveBeenCalledTimes(
        testCase.createsLocator ? 1 : 0,
      );
      if (testCase.createsLocator) {
        expect(f.destroy, testCase.name).toHaveBeenCalledTimes(1);
        expect(f.log.indexOf('destroy'), testCase.name).toBeLessThan(
          f.log.indexOf('lease-release'),
        );
      }
      expect(JSON.stringify(f.state.snapshot), testCase.name).toBe(before);
      expect(f.leases.releaseBookLease, testCase.name).toHaveBeenCalledTimes(1);
      expect(f.gate.tryAcquire(f.id), testCase.name).not.toBeNull();
    }
  });

  it('refuses changed revision, state, content, visibility, conflict and heads before body read', async () => {
    const cases: {
      name: string;
      arrange: (f: Awaited<ReturnType<typeof resumeFixture>>) => void;
      expected: Outcome;
    }[] = [
      {
        name: 'revision changed',
        arrange: f => {
          f.state.snapshot = {...f.state.snapshot, revision: 8};
        },
        expected: {kind: 'refused', reason: 'stale-review'},
      },
      {
        name: 'state changed',
        arrange: f => {
          const state = f.state.snapshot.expected.state;
          if (state === null) throw new Error('Expected local state');
          f.state.snapshot = {
            ...f.state.snapshot,
            expected: {...f.state.snapshot.expected, state: {...state, wordsPerMinute: 300}},
          };
        },
        expected: {kind: 'deferred', reason: 'local-divergence'},
      },
      {
        name: 'content generation changed',
        arrange: f => {
          f.state.snapshot = {
            ...f.state.snapshot,
            expected: {
              ...f.state.snapshot.expected,
              content: {kind: 'present', generation: 2, byteLength: 2048},
            },
          };
        },
        expected: {kind: 'deferred', reason: 'local-divergence'},
      },
      {
        name: 'content absent',
        arrange: f => {
          f.state.snapshot = {
            ...f.state.snapshot,
            expected: {
              ...f.state.snapshot.expected,
              content: {kind: 'absent', generation: 1},
            },
          };
        },
        expected: {kind: 'refused', reason: 'content-absent'},
      },
      {
        name: 'removed publication',
        arrange: f => {
          f.state.snapshot = {
            ...f.state.snapshot,
            expected: {...f.state.snapshot.expected, removed: true},
          };
        },
        expected: {kind: 'refused', reason: 'removed'},
      },
      {
        name: 'book conflict',
        arrange: f => {
          const extra = appendChange(
            f.state.snapshot.journal,
            {kind: 'book', bookId: f.id, value: {
              title: 'Other', author: 'Author', filename: 'resume.epub',
            }},
            uuid(1400),
            [],
          );
          f.state.snapshot = {...f.state.snapshot, journal: extra};
        },
        expected: {kind: 'refused', reason: 'book-conflict'},
      },
      {
        name: 'device head set changed',
        arrange: f => {
          const extra = appendChange(
            f.state.snapshot.journal,
            {kind: 'progress', bookId: f.id, deviceId: RESUME_DEVICE_A, value: {
              cfi: RESUME_CFI_A2, wordsPerMinute: 250, readAt: '2026-12-07T10:00:00Z',
            }},
            uuid(1401),
            [],
          );
          f.state.snapshot = {...f.state.snapshot, journal: extra};
        },
        expected: {kind: 'refused', reason: 'stale-review'},
      },
    ];
    for (const testCase of cases) {
      const f = await resumeFixture();
      const loaded = reviewFrom(await f.session.loadResumeReview(f.id));
      const selection = selectionFor(loaded, RESUME_A_ONE);
      testCase.arrange(f);
      f.readBody.mockClear();
      const before = JSON.stringify(f.state.snapshot);
      const result = await f.session.confirmResumeAdoption({
        review: loaded.review,
        selection,
      });
      expect(result, testCase.name).toEqual({
        kind: 'outcome',
        outcome: testCase.expected,
        refresh: {kind: 'not-needed'},
      });
      expect(f.readBody, testCase.name).not.toHaveBeenCalled();
      expect(f.createLocator, testCase.name).not.toHaveBeenCalled();
      expect(f.commands.adoptSyncResume, testCase.name).not.toHaveBeenCalled();
      expect(JSON.stringify(f.state.snapshot), testCase.name).toBe(before);
      expect(f.gate.tryAcquire(f.id), testCase.name).not.toBeNull();
    }
  });

  it('defers reader busy, contention and pending capture with no durable change or retry', async () => {
    const busy = await resumeFixture();
    const busyReview = reviewFrom(await busy.session.loadResumeReview(busy.id));
    const busySelection = selectionFor(busyReview, RESUME_A_ONE);
    const releaseReader = busy.gate.tryAcquire(busy.id, 'reader');
    if (!releaseReader) throw new Error('Expected reader ownership');
    const busyBefore = JSON.stringify(busy.state.snapshot);
    expect(await busy.session.confirmResumeAdoption({
      review: busyReview.review,
      selection: busySelection,
    })).toEqual({
      kind: 'outcome',
      outcome: {kind: 'deferred', reason: 'reader-busy'},
      refresh: {kind: 'not-needed'},
    });
    expect(busy.leases.acquireBookLease).toHaveBeenCalledTimes(1);
    expect(busy.readBody).not.toHaveBeenCalled();
    expect(busy.commands.adoptSyncResume).not.toHaveBeenCalled();
    expect(JSON.stringify(busy.state.snapshot)).toBe(busyBefore);
    releaseReader();

    const contended = await resumeFixture();
    const contendedReview = reviewFrom(await contended.session.loadResumeReview(contended.id));
    const contendedSelection = selectionFor(contendedReview, RESUME_A_ONE);
    contended.leases.acquireBookLease.mockResolvedValueOnce({
      kind: 'deferred',
      reason: 'contention',
    });
    contended.leases.releaseBookLease.mockClear();
    contended.ports.settleCatalog.mockClear();
    expect(await contended.session.confirmResumeAdoption({
      review: contendedReview.review,
      selection: contendedSelection,
    })).toEqual({
      kind: 'outcome',
      outcome: {kind: 'deferred', reason: 'contention'},
      refresh: {kind: 'not-needed'},
    });
    expect(contended.ports.settleCatalog).not.toHaveBeenCalled();
    expect(contended.readBody).not.toHaveBeenCalled();
    expect(contended.commands.adoptSyncResume).not.toHaveBeenCalled();
    expect(contended.leases.releaseBookLease).not.toHaveBeenCalled();

    const pending = await resumeFixture();
    const pendingReview = reviewFrom(await pending.session.loadResumeReview(pending.id));
    const pendingSelection = selectionFor(pendingReview, RESUME_A_ONE);
    pending.ports.capture.mockResolvedValueOnce({captured: 1, pending: true});
    pending.ports.snapshot.mockClear();
    expect(await pending.session.confirmResumeAdoption({
      review: pendingReview.review,
      selection: pendingSelection,
    })).toEqual({
      kind: 'outcome',
      outcome: {kind: 'deferred', reason: 'pending-capture'},
      refresh: {kind: 'not-needed'},
    });
    expect(pending.ports.snapshot).not.toHaveBeenCalled();
    expect(pending.readBody).not.toHaveBeenCalled();
    expect(pending.commands.adoptSyncResume).not.toHaveBeenCalled();
    expect(pending.leases.releaseBookLease).toHaveBeenCalledTimes(2);
  });

  it('maps native adopt failure and stale selection to sanitized outcomes without retry', async () => {
    const failed = await resumeFixture();
    const review = reviewFrom(await failed.session.loadResumeReview(failed.id));
    const selection = selectionFor(review, RESUME_A_ONE);
    failed.commands.adoptSyncResume.mockRejectedValueOnce(new Error(SENTINEL));
    const result = await failed.session.confirmResumeAdoption({
      review: review.review,
      selection,
    });
    expect(result).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'unavailable'},
      refresh: {kind: 'not-needed'},
    });
    expect(failed.commands.adoptSyncResume).toHaveBeenCalledTimes(1);
    expect(failed.destroy).toHaveBeenCalledTimes(1);
    expect(failed.leases.releaseBookLease).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(result)).not.toContain('SENTINEL');

    const stale = await resumeFixture();
    const staleReview = reviewFrom(await stale.session.loadResumeReview(stale.id));
    const forged = {...selectionFor(staleReview, RESUME_A_ONE), cfi: RESUME_CFI_B};
    expect(await stale.session.confirmResumeAdoption({
      review: staleReview.review,
      selection: forged,
    })).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'invalid-selection'},
      refresh: {kind: 'not-needed'},
    });
    expect(stale.readBody).not.toHaveBeenCalled();
    expect(stale.commands.adoptSyncResume).not.toHaveBeenCalled();

    const unknown = await resumeFixture();
    expect(await unknown.session.confirmResumeAdoption({
      review: staleReview.review,
      selection: selectionFor(staleReview, RESUME_A_ONE),
    })).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'stale-review'},
      refresh: {kind: 'not-needed'},
    });
    expect(unknown.readBody).not.toHaveBeenCalled();
    expect(unknown.commands.adoptSyncResume).not.toHaveBeenCalled();
  });

  it('writes and requests nothing for keep-local, cancel and dismissed reviews', async () => {
    const f = await resumeFixture();
    const loaded = reviewFrom(await f.session.loadResumeReview(f.id));
    expect(loaded.keepLocal).toEqual({deviceId: RESUME_LOCAL_DEVICE, cfi: RESUME_CFI_LOCAL});
    const selection = selectionFor(loaded, RESUME_A_ONE);
    f.commands.adoptSyncResume.mockClear();
    f.readBody.mockClear();
    f.createLocator.mockClear();
    f.ports.refresh.mockClear();
    f.session.dismiss();
    expect(await f.session.confirmResumeAdoption({
      review: loaded.review,
      selection,
    })).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'stale-review'},
      refresh: {kind: 'not-needed'},
    });
    expect(f.commands.adoptSyncResume).not.toHaveBeenCalled();
    expect(f.readBody).not.toHaveBeenCalled();
    expect(f.createLocator).not.toHaveBeenCalled();
    expect(f.ports.refresh).not.toHaveBeenCalled();
    expect(f.gate.tryAcquire(f.id)).not.toBeNull();
  });
});

describe('native materialization session factory', () => {
  function rejectIndexedDb() {
    const open = vi.fn(() => {
      throw new Error('IndexedDB must not be accessed');
    });
    vi.stubGlobal('indexedDB', {open});
    return open;
  }

  function metadataFor(id: string): BookMetadata {
    return {id, title: 'Sample Book', author: 'Sample Author', filename: 'sample.epub'};
  }

  function catalogItem(meta: BookMetadata) {
    return {
      metadata: meta,
      content: {kind: 'present' as const, generation: 1, byteLength: 1024},
      removed: false,
      recoverability: {kind: 'verified' as const, evidenceId: EVIDENCE_ID},
    };
  }

  beforeEach(() => {
    nativeHost.invoke.mockReset();
    nativeHost.isTauri.mockReset();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('stays unavailable in browser preview and never touches IndexedDB', async () => {
    const open = rejectIndexedDb();
    nativeHost.isTauri.mockReturnValue(false);
    const storage = await import('../storage');
    expect(storage.nativeMaterializationSession({
      read: vi.fn(async () => null),
      nextRequestId: () => '7',
    })).toBeUndefined();
    expect(nativeHost.invoke).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('composes native lifecycle without IndexedDB or provider access outside confirmed actions', async () => {
    const open = rejectIndexedDb();
    nativeHost.isTauri.mockReturnValue(true);
    const meta = metadataFor(BOOK);
    const state = {id: BOOK, cfi: null, highlights: [], wordsPerMinute: 225};
    const expectedForPlan: Expected = {
      metadata: meta,
      state,
      content: {kind: 'present', generation: 1, byteLength: 1024},
      removed: false,
    };
    const readProvider = vi.fn(async (_id: string): Promise<ArrayBuffer | null> => null);
    nativeHost.invoke.mockImplementation(command => {
      switch (command) {
        case 'list_materialization_catalog':
          return Promise.resolve({
            revision: 7,
            pendingCapture: false,
            items: [catalogItem(meta)],
          });
        case 'read_sync_snapshot':
          return Promise.resolve({revision: 7, document: null, pending: null});
        case 'read_reading_state_v2':
          return Promise.resolve(state);
        case 'acquire_book_lease':
          return Promise.resolve({kind: 'acquired', leaseId: LEASE_ID});
        case 'release_book_lease':
          return Promise.resolve({released: true});
        case 'evict_sync_content':
          return Promise.resolve({kind: 'applied', revision: 8});
        case 'acquire_sync_session':
          return Promise.resolve({
            requestId: '7',
            runId: FOREGROUND_RUN,
            provider: {kind: 'webdav', session: 1, destination: FOREGROUND_DESTINATION},
            scope: {
              configurationId: 'configuration-1',
              kind: 'webdav',
              destination: FOREGROUND_DESTINATION,
            },
            lastSuccess: null,
          });
        case 'verify_sync_recoverability':
          return Promise.resolve({kind: 'applied', revision: 7});
        case 'finish_sync_run':
          return Promise.resolve({terminal: 'deferred'});
        default:
          return Promise.reject(new Error('Unexpected native command: ' + command));
      }
    });

    const storage = await import('../storage');
    const session = storage.nativeMaterializationSession({
      read: readProvider,
      nextRequestId: () => '7',
    });
    if (!session) throw new Error('Expected native session');
    expect(nativeHost.invoke).not.toHaveBeenCalled();
    expect(readProvider).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();

    const entry = lifecycleEntry({
      versions: [{operationId: HEAD_ONE, metadata: meta}],
      observedOperation: HEAD_ONE,
      localMetadata: meta,
      content: {kind: 'present', generation: 1, byteLength: 1024},
    });
    const eviction = await session.confirmLifecycle({
      plan: lifecyclePlan('evict', entry, expectedForPlan),
    });
    expect(eviction).toEqual({
      kind: 'outcome',
      outcome: {kind: 'applied', revision: 8},
      refresh: {kind: 'refreshed'},
    });
    expect(readProvider).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    const evictCommands = nativeHost.invoke.mock.calls.map(([command]) => command);
    expect(evictCommands).toContain('evict_sync_content');
    expect(evictCommands).not.toContain('acquire_sync_session');
    expect(evictCommands).not.toContain('verify_sync_recoverability');
    expect(evictCommands).not.toContain('install_sync_content');

    nativeHost.invoke.mockClear();
    const verification = await session.confirmLifecycle({
      plan: lifecyclePlan('verify-copy', entry, expectedForPlan),
    });
    expect(verification).toEqual({
      kind: 'outcome',
      outcome: {kind: 'applied', revision: 7},
      refresh: {kind: 'refreshed'},
    });
    expect(nativeHost.invoke).toHaveBeenCalledWith('acquire_sync_session', {
      input: {requestId: '7'},
    });
    expect(nativeHost.invoke).toHaveBeenCalledWith('verify_sync_recoverability', {
      input: {bookId: BOOK, revision: 7, bookHeadId: HEAD_ONE, runId: FOREGROUND_RUN},
    });
    expect(nativeHost.invoke).toHaveBeenCalledWith('finish_sync_run', {
      input: {runId: FOREGROUND_RUN, terminal: 'deferred'},
    });
    expect(readProvider).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    'canonical', 'absent', 'settle-failure',
    'native-state-failure', 'local-read-failure',
  ] as const)('composes offline resume with %s state and settles the catalog before capture', async scenario => {
    const open = vi.fn(() => {
      throw new Error('IndexedDB must not be accessed');
    });
    vi.stubGlobal('indexedDB', {open});
    nativeHost.isTauri.mockReturnValue(true);
    const bytes = epubBytes();
    const id = await epubIdentity(bytes);
    const meta = metadataFor(id);
    const localDevice = uuid(9000);
    const remoteDevice = uuid(9001);
    const bookHead = uuid(9002);
    const remoteHead = uuid(9003);
    const localCfi = 'epubcfi(/6/4)';
    const remoteCfi = 'epubcfi(/6/4!/4/2/1:5)';
    let journal = appendChange(
      emptyJournal(),
      {kind: 'book', bookId: id, value: {
        title: meta.title, author: meta.author, filename: meta.filename,
      }},
      bookHead,
      [],
    );
    journal = appendChange(
      journal,
      {kind: 'progress', bookId: id, deviceId: remoteDevice, value: {
        cfi: remoteCfi, wordsPerMinute: 260, readAt: '2026-12-01T10:00:00Z',
      }},
      remoteHead,
      [],
    );
    const localState = {
      id,
      cfi: localCfi,
      highlights: [],
      wordsPerMinute: 280,
    };
    const expectedState = scenario === 'absent' ? null : localState;
    const document = JSON.stringify({
      version: 1,
      deviceId: localDevice,
      journal: JSON.parse(encodeJournal(journal)),
      observed: {[id + '/book']: bookHead},
    });
    const resolveLocator = vi.fn(async (_bytes: ArrayBuffer, cfi: string) => ({
      kind: 'resolved' as const,
      cfi,
    }));
    const destroy = vi.fn();
    const readProvider = vi.fn(async (_bookId: string): Promise<ArrayBuffer | null> => bytes);
    nativeHost.invoke.mockImplementation(command => {
      switch (command) {
        case 'list_materialization_catalog':
          if (scenario === 'settle-failure') return Promise.reject(new Error(SENTINEL));
          return Promise.resolve({
            revision: 7,
            pendingCapture: false,
            items: [{
              metadata: meta,
              content: {kind: 'present', generation: 1, byteLength: bytes.byteLength},
              removed: false,
              recoverability: {kind: 'verified', evidenceId: EVIDENCE_ID},
            }],
          });
        case 'read_sync_snapshot':
          return Promise.resolve({revision: 7, document, pending: null});
        case 'read_reading_state_v2':
          return scenario === 'native-state-failure'
            ? Promise.reject(new Error(SENTINEL))
            : Promise.resolve(expectedState);
        case 'read_publication_v2':
          return scenario === 'local-read-failure'
            ? Promise.reject(new Error(SENTINEL))
            : Promise.resolve(bytes);
        case 'acquire_book_lease':
          return Promise.resolve({kind: 'acquired', leaseId: LEASE_ID});
        case 'release_book_lease':
          return Promise.resolve({released: true});
        case 'adopt_sync_resume':
          return Promise.resolve({kind: 'applied', revision: 8});
        default:
          return Promise.reject(new Error('Unexpected native command: ' + command));
      }
    });

    const storage = await import('../storage');
    const session = storage.nativeMaterializationSession({
      read: readProvider,
      localDeviceId: () => localDevice,
      locator: () => ({resolveLocator, destroy}),
    });
    if (!session) throw new Error('Expected native session');
    expect(nativeHost.invoke).not.toHaveBeenCalled();
    expect(readProvider).not.toHaveBeenCalled();
    expect(resolveLocator).not.toHaveBeenCalled();
    expect(destroy).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();

    const reviewResult = await session.loadResumeReview(id);
    if (scenario === 'settle-failure' || scenario === 'native-state-failure') {
      expect(reviewResult).toEqual({kind: 'refused', reason: 'unavailable'});
      const commands = nativeHost.invoke.mock.calls.map(([command]) => command);
      if (scenario === 'settle-failure') {
        // Settlement fails before capture, so no journal or state is read.
        expect(commands).not.toContain('read_sync_snapshot');
        expect(commands).not.toContain('read_reading_state_v2');
      }
      expect(open).not.toHaveBeenCalled();
      expect(commands).not.toContain('adopt_sync_resume');
      expect(commands).not.toContain('write_leased_reading_state');
      expect(readProvider).not.toHaveBeenCalled();
      expect(resolveLocator).not.toHaveBeenCalled();
      expect(storage.readerSessionGate.tryAcquire(id)).not.toBeNull();
      return;
    }
    const loaded = reviewFrom(reviewResult);
    expect(loaded.review.localDeviceId).toBe(localDevice);
    expect(loaded.keepLocal).toEqual({
      deviceId: localDevice, cfi: expectedState?.cfi ?? null,
    });
    expect(loaded.review.expected.state).toEqual(expectedState);
    expect(loaded.review.candidates).toEqual([
      {
        deviceId: remoteDevice,
        operationId: remoteHead,
        deviceHeads: [remoteHead],
        cfi: remoteCfi,
        declaredReadAt: '2026-12-01T10:00:00Z',
        fraction: null,
      },
    ]);
    expect(readProvider).not.toHaveBeenCalled();
    expect(resolveLocator).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    const reviewCommands = nativeHost.invoke.mock.calls.map(([command]) => command);
    expect(reviewCommands).not.toContain('acquire_sync_session');
    expect(reviewCommands).not.toContain('verify_sync_recoverability');
    expect(reviewCommands).not.toContain('read_publication_v2');
    expect(reviewCommands).not.toContain('adopt_sync_resume');

    const candidate = loaded.review.candidates[0];
    const adopted = await session.confirmResumeAdoption({
      review: loaded.review,
      selection: {
        deviceId: candidate.deviceId,
        progressId: candidate.operationId,
        deviceHeads: candidate.deviceHeads,
        cfi: candidate.cfi,
      },
    });
    if (scenario === 'local-read-failure') {
      expect(adopted).toEqual({
        kind: 'outcome',
        outcome: {kind: 'refused', reason: 'unavailable'},
        refresh: {kind: 'not-needed'},
      });
      expect(readProvider).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
      expect(resolveLocator).not.toHaveBeenCalled();
      expect(nativeHost.invoke.mock.calls.map(([command]) => command))
        .not.toContain('adopt_sync_resume');
      expect(storage.readerSessionGate.tryAcquire(id)).not.toBeNull();
      return;
    }
    expect(adopted).toMatchObject({
      kind: 'outcome',
      outcome: {kind: 'applied', revision: 8},
      refresh: {kind: 'refreshed'},
      adopted: {
        nextState: {
          id, cfi: remoteCfi, highlights: [],
          wordsPerMinute: scenario === 'absent' ? 225 : 280,
        },
        staging: {kind: 'ordinary-capture', immediateOperation: null},
      },
    });
    expect(readProvider).not.toHaveBeenCalled();
    expect(nativeHost.invoke).toHaveBeenCalledWith('read_publication_v2', {
      input: {bookId: id},
    });
    expect(resolveLocator).toHaveBeenCalledWith(bytes, remoteCfi);
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(nativeHost.invoke).toHaveBeenCalledWith('adopt_sync_resume', {
      input: {
        bookId: id,
        revision: 7,
        expected: {
          metadata: meta,
          state: expectedState,
          content: {kind: 'present', generation: 1, byteLength: bytes.byteLength},
          removed: false,
        },
        leaseId: LEASE_ID,
        deviceId: remoteDevice,
        progressId: remoteHead,
        deviceHeads: [remoteHead],
        cfi: remoteCfi,
      },
    });
    if (scenario === 'canonical') expect(open).not.toHaveBeenCalled();
    const commands = nativeHost.invoke.mock.calls.map(([command]) => command);
    expect(commands).not.toContain('acquire_sync_session');
    expect(commands).not.toContain('verify_sync_recoverability');
    expect(commands).not.toContain('install_sync_content');
    expect(commands).not.toContain('redownload_sync_content');
  });
});

function restorePlan(overrides: Partial<RestoreMutationPlan> = {}): RestoreMutationPlan {
  return {
    bookId: BOOK,
    revision: 7,
    expected: snapshot().expected,
    reviewedHeads: [HEAD_ONE, HEAD_TWO],
    exactHeads: [HEAD_TWO, HEAD_ONE],
    ...overrides,
  };
}

describe('restore orchestration', () => {
  it('sends one guarded restore under the mutation lease and refreshes', async () => {
    const f = lifecycleFixture();
    const plan = restorePlan();
    const result = await f.session.restorePublication(plan);
    expect(result).toEqual({
      kind: 'outcome',
      outcome: {kind: 'applied', revision: 8},
      refresh: {kind: 'refreshed'},
    });
    expect(f.log).toEqual([
      'lease-acquire', 'settle', 'capture:' + CAPTURE_SETTLEMENT_LIMIT, 'snapshot',
      'restore', 'refresh', 'lease-release',
    ]);
    expect(f.commands.restoreSyncPublication).toHaveBeenCalledTimes(1);
    expect(f.commands.restoreSyncPublication).toHaveBeenCalledWith({
      bookId: BOOK,
      revision: 7,
      expected: plan.expected,
      leaseId: LEASE_ID,
      reviewedHeads: [HEAD_ONE, HEAD_TWO],
      operationId: uuid(700),
    });
    expect(f.commands.removeSyncPublication).not.toHaveBeenCalled();
    expect(f.gate.tryAcquire(BOOK)).not.toBeNull();
  });

  it('refreshes on unchanged and passes deferred or refused outcomes through without refresh', async () => {
    const unchanged = lifecycleFixture();
    unchanged.commands.restoreSyncPublication.mockResolvedValueOnce({kind: 'unchanged', revision: 7});
    expect(await unchanged.session.restorePublication(restorePlan())).toEqual({
      kind: 'outcome',
      outcome: {kind: 'unchanged', revision: 7},
      refresh: {kind: 'refreshed'},
    });
    for (const outcome of [
      {kind: 'deferred', reason: 'pending-capture'},
      {kind: 'refused', reason: 'stale-review'},
    ] as const) {
      const f = lifecycleFixture();
      f.commands.restoreSyncPublication.mockResolvedValueOnce(outcome);
      expect(await f.session.restorePublication(restorePlan())).toEqual({
        kind: 'outcome', outcome, refresh: {kind: 'not-needed'},
      });
      expect(f.ports.refresh).not.toHaveBeenCalled();
    }
  });

  it('maps a rejected command to a sanitized outcome without retrying and releases the lease', async () => {
    const f = lifecycleFixture();
    f.commands.restoreSyncPublication.mockRejectedValueOnce(new Error(SENTINEL));
    const result = await f.session.restorePublication(restorePlan());
    expect(JSON.stringify(result)).not.toContain('SENTINEL');
    expect(result).toMatchObject({kind: 'outcome', outcome: {kind: 'refused'}});
    expect(f.commands.restoreSyncPublication).toHaveBeenCalledTimes(1);
    expect(f.leases.releaseBookLease).toHaveBeenCalledTimes(1);
  });

  it('refuses a stale revision, pending capture, a busy reader and malformed plans without a command', async () => {
    const stale = lifecycleFixture({initial: snapshot({revision: 8})});
    expect(await stale.session.restorePublication(restorePlan())).toEqual({
      kind: 'outcome',
      outcome: {kind: 'refused', reason: 'stale-review'},
      refresh: {kind: 'not-needed'},
    });
    const pending = lifecycleFixture({capture: {captured: 1, pending: true}});
    expect(await pending.session.restorePublication(restorePlan())).toEqual({
      kind: 'outcome',
      outcome: {kind: 'deferred', reason: 'pending-capture'},
      refresh: {kind: 'not-needed'},
    });
    const busy = lifecycleFixture();
    const releaseReader = busy.gate.tryAcquire(BOOK, 'reader');
    if (!releaseReader) throw new Error('Expected reader ownership');
    expect(await busy.session.restorePublication(restorePlan())).toEqual({
      kind: 'outcome',
      outcome: {kind: 'deferred', reason: 'reader-busy'},
      refresh: {kind: 'not-needed'},
    });
    expect(busy.leases.acquireBookLease).not.toHaveBeenCalled();
    for (const bad of [
      restorePlan({reviewedHeads: []}),
      restorePlan({reviewedHeads: [HEAD_ONE, HEAD_ONE]}),
      restorePlan({exactHeads: [HEAD_ONE]}),
      restorePlan({bookId: 'nope'}),
    ]) {
      const f = lifecycleFixture();
      expect(await f.session.restorePublication(bad)).toEqual({
        kind: 'outcome',
        outcome: {kind: 'refused', reason: 'invalid-selection'},
        refresh: {kind: 'not-needed'},
      });
      expect(f.leases.acquireBookLease).not.toHaveBeenCalled();
    }
    for (const f of [stale, pending]) {
      expect(f.commands.restoreSyncPublication).not.toHaveBeenCalled();
      expect(f.leases.releaseBookLease).toHaveBeenCalledTimes(1);
    }
  });

  it('refuses a missing command and a consumed or concurrent duplicate plan', async () => {
    const f = lifecycleFixture();
    const plan = restorePlan();
    const first = f.session.restorePublication(plan);
    const concurrent = await f.session.restorePublication(restorePlan());
    expect(concurrent).toMatchObject({outcome: {kind: 'refused', reason: 'stale-review'}});
    await first;
    expect(await f.session.restorePublication(plan)).toMatchObject({
      outcome: {kind: 'refused', reason: 'stale-review'},
    });
    expect(f.commands.restoreSyncPublication).toHaveBeenCalledTimes(1);

    const missing = lifecycleFixture();
    const withoutCommand = new MaterializationSession({
      ...missing.ports,
      commands: {...missing.commands, restoreSyncPublication: undefined},
    });
    expect(await withoutCommand.restorePublication(restorePlan())).toMatchObject({
      outcome: {kind: 'refused', reason: 'unavailable'},
    });
  });

  it('ignores a call made after dismissal and a result that arrives after dismissal', async () => {
    const f = lifecycleFixture();
    const flow = {generation: () => 0, isCurrent: () => false};
    expect(await f.session.restorePublication(restorePlan(), flow)).toEqual({kind: 'ignored'});
    expect(f.leases.acquireBookLease).not.toHaveBeenCalled();
    expect(f.commands.restoreSyncPublication).not.toHaveBeenCalled();
  });

  it('keeps a committed restore when the lease release fails and rejects otherwise', async () => {
    const f = lifecycleFixture();
    f.leases.releaseBookLease.mockRejectedValueOnce(new Error('release failed'));
    expect(await f.session.restorePublication(restorePlan())).toEqual({
      kind: 'outcome',
      outcome: {kind: 'applied', revision: 8},
      refresh: {kind: 'refreshed'},
      leaseReleaseFailed: true,
    });
    expect(f.commands.restoreSyncPublication).toHaveBeenCalledTimes(1);
    const stale = lifecycleFixture({initial: snapshot({revision: 8})});
    stale.leases.releaseBookLease.mockRejectedValueOnce(new Error('release failed'));
    await expect(stale.session.restorePublication(restorePlan())).rejects.toThrow('release failed');
  });
});

describe('lease release failure after a committed action', () => {
  it.each(['evict','remove'] as const)('keeps the committed %s outcome and reports the release failure', async action => {
    const f = lifecycleFixture();
    f.leases.releaseBookLease.mockRejectedValueOnce(new Error('release failed'));
    expect(await f.session.confirmLifecycle({plan: lifecyclePlan(action)})).toEqual({
      kind: 'outcome',
      outcome: {kind: 'applied', revision: 8},
      refresh: {kind: 'refreshed'},
      leaseReleaseFailed: true,
    });
    expect(f.gate.tryAcquire(BOOK)).not.toBeNull();
  });

  it('still rejects when nothing was committed', async () => {
    const f = lifecycleFixture({initial: snapshot({revision: 8})});
    f.leases.releaseBookLease.mockRejectedValueOnce(new Error('release failed'));
    await expect(f.session.confirmLifecycle({plan: lifecyclePlan('evict')})).rejects.toThrow('release failed');
  });

  it('keeps a committed projection report and reports the release failure', async () => {
    const f = lifecycleFixture({initial: snapshot()});
    f.leases.releaseBookLease.mockRejectedValueOnce(new Error('release failed'));
    expect(await f.session.projectPublication(BOOK)).toMatchObject({
      kind: 'report',
      report: {publications: [{outcome: {kind: 'applied'}}]},
      leaseReleaseFailed: true,
    });
  });
});

describe('dismissal of an in-flight transfer', () => {
  it('aborts the signal handed to the transfer port', async () => {
    let signal: AbortSignal | undefined;
    const base = lifecycleFixture();
    const finish = deferred<void>();
    const session = new MaterializationSession({
      ...base.ports,
      transfer: {
        transfer: async confirmation => {
          signal = confirmation.signal;
          await finish.promise;
          return {status: 'outcome', outcome: {kind: 'refused', reason: 'cancelled'}};
        },
      },
    });
    const pending = session.confirmLifecycle({plan: redownloadPlan()});
    await vi.waitFor(() => expect(signal).toBeDefined());
    expect(signal?.aborted).toBe(false);
    session.dismiss();
    expect(signal?.aborted).toBe(true);
    finish.resolve();
    await pending;
  });
});
