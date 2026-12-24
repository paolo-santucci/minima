/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { BookMetadata, Highlight, ReadingState } from '../model';
import { strings } from '../strings';
import {
  APPLIED_MESSAGE,
  ContractError,
  DEFERRED_REASONS,
  GENERAL_INVALID_SELECTION_MESSAGE,
  MAX_HEAD_SET,
  MAX_JOURNAL_BYTES,
  MAX_JOURNAL_OPERATIONS,
  OUTCOME_REASONS,
  REASON_MESSAGES,
  REFUSED_REASONS,
  UNCHANGED_MESSAGE,
  decodeAnnotationReview,
  decodeAvailability,
  decodeBookReview,
  decodeCatalogItem,
  decodeCatalogReply,
  decodeEntityResult,
  decodeExpected,
  decodeGuard,
  decodeLeaseReply,
  decodeLocatorResolution,
  decodeMaterializationReport,
  decodeOutcome,
  decodePublicationResult,
  decodeReadingState,
  decodeReleaseReply,
  decodeResumeReview,
  decodeWriteLeasedStateReply,
  encodeAcquireLeaseRequest,
  encodeAdoptRequest,
  encodeAnnotationRequest,
  encodeEvictRequest,
  encodeInstallRequest,
  encodeProjectRequest,
  encodeReadBookRequest,
  encodeReleaseLeaseRequest,
  encodeRemoveRequest,
  encodeRestoreRequest,
  encodeVerifyRequest,
  encodeWriteLeasedStateRequest,
  outcomeMessage,
  reasonMessage,
  sameBookMetadata,
  sameExpected,
  sameHighlight,
  sameReadingState,
  selectionMessage,
  validateAcquireLeaseRequest,
  validateAdoptRequest,
  validateAnnotationRequest,
  validateEvictRequest,
  validateInstallRequest,
  validateJournalCapacity,
  validateProjectRequest,
  validateReadBookRequest,
  validateReleaseLeaseRequest,
  validateRemoveRequest,
  validateRestoreRequest,
  validateVerifyRequest,
  validateWriteLeasedStateRequest,
  type AcquireLeaseRequest,
  type AdoptRequest,
  type AnnotationRequest,
  type AnnotationReview,
  type Availability,
  type BookReview,
  type CatalogItem,
  type CatalogReply,
  type EntityResult,
  type EvictRequest,
  type Expected,
  type Guard,
  type InstallRequest,
  type LeaseReply,
  type LocatorResolution,
  type LocatorValidator,
  type MaterializationReport,
  type Outcome,
  type OutcomeReason,
  type ProjectRequest,
  type PublicationResult,
  type ReadBookRequest,
  type ReleaseLeaseRequest,
  type ReleaseReply,
  type RemoveRequest,
  type ResumeReview,
  type RestoreRequest,
  type VerifyRequest,
  type WriteLeasedStateReply,
  type WriteLeasedStateRequest,
} from './materialization-contract';

const BOOK = 'a'.repeat(64);
const OTHER_BOOK = 'b'.repeat(64);
const LEASE_ID = '11111111-1111-4111-8111-111111111111';
const HIGHLIGHT_ID = '22222222-2222-4222-8222-222222222222';
const DEVICE_ID = '33333333-3333-4333-8333-333333333333';
const EVIDENCE_ID = '44444444-4444-4444-8444-444444444444';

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

const presentContent: Availability = { kind: 'present', generation: 2, byteLength: 1024 };
const absentContent: Availability = { kind: 'absent', generation: 3 };

const expected: Expected = {
  metadata,
  state,
  content: presentContent,
  removed: false,
};

const guard: Guard = {
  bookId: BOOK,
  revision: 7,
  expected,
  leaseId: LEASE_ID,
};

const expectedAbsent: Expected = {
  metadata: null,
  state: null,
  content: null,
  removed: false,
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

const restoreRequest: RestoreRequest = {
  ...guard,
  reviewedHeads: [headId(1), headId(2)],
  operationId: headId(3),
};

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
const readBookRequest: ReadBookRequest = { bookId: BOOK };

const bookReview: BookReview = {
  bookId: BOOK,
  revision: 7,
  heads: [headId(1), headId(2)],
  expected,
};

const annotationReview: AnnotationReview = {
  ...bookReview,
  highlightId: HIGHLIGHT_ID,
  highlightHeads: [headId(3), headId(4)],
  alternatives: [
    {
      operationId: headId(3),
      value: highlight,
      provenance: { parents: [headId(5)], declaredCreatedAt: '2026-12-13T10:00:00Z' },
    },
    {
      operationId: headId(4),
      value: null,
      provenance: { parents: [], declaredCreatedAt: null },
    },
  ],
};

const resumeReview: ResumeReview = {
  ...bookReview,
  localDeviceId: DEVICE_ID,
  localCfi: 'epubcfi(/6/4)',
  candidates: [
    {
      deviceId: DEVICE_ID,
      operationId: headId(6),
      deviceHeads: [headId(6), headId(7)],
      cfi: 'epubcfi(/6/4!/4/2/1:0)',
      declaredReadAt: '2026-12-13T10:00:00Z',
      fraction: 0.42,
    },
  ],
};

const catalogItem: CatalogItem = {
  metadata,
  content: absentContent,
  removed: false,
  recoverability: { kind: 'verified', evidenceId: EVIDENCE_ID },
};

const catalogReply: CatalogReply = {
  revision: 9,
  pendingCapture: true,
  items: [catalogItem],
};

const entityResult: EntityResult = {
  entityKey: `${BOOK}/book`,
  outcome: { kind: 'applied', revision: 8 },
};

const publicationResult: PublicationResult = {
  bookId: BOOK,
  outcome: { kind: 'deferred', reason: 'annotation-conflict' },
  entities: [entityResult],
};

const report: MaterializationReport = {
  reviewedRevision: 9,
  publications: [publicationResult],
};

const SENTINELS = [
  'SENTINEL_NOTE-7e4a',
  'SENTINEL_PATH-/home/secret/book.epub',
  'SENTINEL_SQL-SELECT * FROM secrets',
  'SENTINEL_PROVIDER-raw-body',
];

function failure(run: () => unknown): ContractError {
  try {
    run();
  } catch (error) {
    if (error instanceof ContractError) return error;
    throw error;
  }
  throw new Error('expected a ContractError');
}

function expectFailure(run: () => unknown, code: ContractError['code']): ContractError {
  const error = failure(run);
  expect(error.code).toBe(code);
  expect(error.message.length).toBeGreaterThan(0);
  expect(error.message.length).toBeLessThanOrEqual(256);
  for (const sentinel of SENTINELS) expect(error.message).not.toContain(sentinel);
  expect(error.message).not.toMatch(/SELECT|FROM|sqlite|dropbox|webdav/i);
  expect(error.cause).toBeUndefined();
  return error;
}

function roundTripEncoded<T>(value: T, encode: (input: unknown) => { input: T }): void {
  const parsed: unknown = JSON.parse(JSON.stringify(value));
  expect(encode(parsed)).toEqual({ input: value });
}

function roundTripDecoded<T>(value: T, decode: (input: unknown) => T): T {
  const parsed: unknown = JSON.parse(JSON.stringify(value));
  return decode(parsed);
}

describe('round-trip every §5.1 contract shape', () => {
  it('accepts every request encoder and validator with camelCase fields', () => {
    roundTripEncoded(acquireRequest, encodeAcquireLeaseRequest);
    roundTripEncoded(releaseRequest, encodeReleaseLeaseRequest);
    roundTripEncoded(writeStateRequest, encodeWriteLeasedStateRequest);
    roundTripEncoded(readBookRequest, encodeReadBookRequest);
    roundTripEncoded(projectLive, encodeProjectRequest);
    roundTripEncoded(projectTombstone, encodeProjectRequest);
    roundTripEncoded(annotationRequest, encodeAnnotationRequest);
    roundTripEncoded(installRequest, encodeInstallRequest);
    roundTripEncoded(verifyRequest, encodeVerifyRequest);
    roundTripEncoded(evictRequest, encodeEvictRequest);
    roundTripEncoded(removeRequest, encodeRemoveRequest);
    roundTripEncoded(restoreRequest, encodeRestoreRequest);
    roundTripEncoded(adoptRequest, encodeAdoptRequest);

    expect(validateAcquireLeaseRequest(acquireRequest)).toEqual(acquireRequest);
    expect(validateReleaseLeaseRequest(releaseRequest)).toEqual(releaseRequest);
    expect(validateWriteLeasedStateRequest(writeStateRequest)).toEqual(writeStateRequest);
    expect(validateReadBookRequest(readBookRequest)).toEqual(readBookRequest);
    expect(validateProjectRequest(projectLive)).toEqual(projectLive);
    expect(validateProjectRequest(projectTombstone)).toEqual(projectTombstone);
    expect(validateAnnotationRequest(annotationRequest)).toEqual(annotationRequest);
    expect(validateInstallRequest(installRequest)).toEqual(installRequest);
    expect(validateVerifyRequest(verifyRequest)).toEqual(verifyRequest);
    expect(validateEvictRequest(evictRequest)).toEqual(evictRequest);
    expect(validateRemoveRequest(removeRequest)).toEqual(removeRequest);
    expect(validateRestoreRequest(restoreRequest)).toEqual(restoreRequest);
    expect(validateAdoptRequest(adoptRequest)).toEqual(adoptRequest);
  });

  it('uses camelCase request fields and kebab-case variants', () => {
    expect(Object.keys(projectLive)).toEqual(
      expect.arrayContaining(['bookId', 'expected', 'leaseId', 'kind', 'bookHeadId', 'nextMetadata']),
    );
    expect(Object.keys(annotationRequest)).toEqual(
      expect.arrayContaining(['bookHeads', 'highlightId', 'reviewedHeads', 'resolution']),
    );
    const snakeCase = {
      book_id: BOOK,
      revision: 1,
      expected,
      lease_id: LEASE_ID,
      kind: 'tombstone',
      bookHeadId: headId(1),
    };
    expectFailure(() => validateProjectRequest(snakeCase), 'invalid-request');
    expect(roundTripDecoded({ kind: 'deferred', reason: 'stale-revision' }, decodeOutcome)).toEqual({
      kind: 'deferred',
      reason: 'stale-revision',
    });
    expectFailure(
      () => decodeOutcome({ kind: 'deferred', reason: 'staleRevision' }),
      'storage-error',
    );
  });

  it('round-trips shared, reply, review, catalog, lease and locator shapes', () => {
    expect(roundTripDecoded(presentContent, decodeAvailability)).toEqual(presentContent);
    expect(roundTripDecoded(absentContent, decodeAvailability)).toEqual(absentContent);
    expect(roundTripDecoded(expected, decodeExpected)).toEqual(expected);
    expect(roundTripDecoded(expectedAbsent, decodeExpected)).toEqual(expectedAbsent);
    expect(roundTripDecoded(guard, decodeGuard)).toEqual(guard);

    const outcomes: Outcome[] = [
      { kind: 'applied', revision: 8 },
      { kind: 'unchanged', revision: 8 },
      { kind: 'deferred', reason: 'annotation-conflict' },
      { kind: 'refused', reason: 'not-recoverable' },
    ];
    for (const outcome of outcomes) {
      expect(roundTripDecoded(outcome, decodeOutcome)).toEqual(outcome);
    }
    expect(roundTripDecoded(entityResult, decodeEntityResult)).toEqual(entityResult);
    expect(roundTripDecoded(publicationResult, decodePublicationResult)).toEqual(publicationResult);
    expect(roundTripDecoded(report, decodeMaterializationReport)).toEqual(report);
    expect(roundTripDecoded(bookReview, decodeBookReview)).toEqual(bookReview);
    expect(roundTripDecoded(annotationReview, decodeAnnotationReview)).toEqual(annotationReview);
    expect(roundTripDecoded(resumeReview, decodeResumeReview)).toEqual(resumeReview);

    const catalogItems: CatalogItem[] = [
      catalogItem,
      { ...catalogItem, recoverability: { kind: 'missing' } },
      { ...catalogItem, recoverability: { kind: 'stale' } },
    ];
    catalogItems.push({ ...catalogItem, origin: 'download' }, { ...catalogItem, origin: 'import' });
    expect(() => decodeCatalogItem({ ...catalogItem, origin: 'other' })).toThrow();
    for (const item of catalogItems) {
      expect(roundTripDecoded(item, decodeCatalogItem)).toEqual(item);
    }
    expect(roundTripDecoded(catalogReply, decodeCatalogReply)).toEqual(catalogReply);

    const leaseReplies: LeaseReply[] = [
      { kind: 'acquired', leaseId: LEASE_ID },
      { kind: 'deferred', reason: 'reader-busy' },
      { kind: 'deferred', reason: 'contention' },
    ];
    for (const reply of leaseReplies) {
      expect(roundTripDecoded(reply, decodeLeaseReply)).toEqual(reply);
    }

    const releaseReply: ReleaseReply = { released: false };
    expect(roundTripDecoded(releaseReply, decodeReleaseReply)).toEqual(releaseReply);
    const saved: WriteLeasedStateReply = { saved: true };
    expect(roundTripDecoded(saved, decodeWriteLeasedStateReply)).toEqual(saved);
    expect(roundTripDecoded(state, decodeReadingState)).toEqual(state);

    const resolutions: LocatorResolution[] = [
      { kind: 'resolved', cfi: 'epubcfi(/6/4!/4/2/1:0)' },
      { kind: 'invalid' },
      { kind: 'unavailable' },
    ];
    for (const resolution of resolutions) {
      expect(roundTripDecoded(resolution, decodeLocatorResolution)).toEqual(resolution);
    }
  });

  it('implements the platform-free LocatorValidator interface without extra methods', async () => {
    const validator: LocatorValidator = {
      resolveLocator: async (bytes, cfi) => {
        expect(bytes).toBeInstanceOf(ArrayBuffer);
        return { kind: 'resolved', cfi };
      },
      destroy: () => undefined,
    };
    expect(await validator.resolveLocator(new ArrayBuffer(0), 'epubcfi(/6/4)')).toEqual({
      kind: 'resolved',
      cfi: 'epubcfi(/6/4)',
    });
    validator.destroy();
    expect(Object.keys(validator).sort()).toEqual(['destroy', 'resolveLocator']);
  });
});

describe('closed reason vocabulary and fixed copy', () => {
  it('contains the closed deferred and refused enums including M4 reasons', () => {
    expect(DEFERRED_REASONS).toEqual([
      'stale-revision',
      'local-divergence',
      'pending-capture',
      'reader-busy',
      'contention',
      'annotation-conflict',
    ]);
    expect(REFUSED_REASONS).toEqual([
      'stale-review',
      'invalid-selection',
      'invalid-locator',
      'content-absent',
      'already-present',
      'removed',
      'book-conflict',
      'not-recoverable',
      'evidence-stale',
      'only-known-copy',
      'unavailable',
      'cancelled',
      'offline',
      'unsupported-content',
      'journal-limit',
    ]);
    expect(DEFERRED_REASONS).toContain('annotation-conflict');
    expect(REFUSED_REASONS).toContain('not-recoverable');
    expect(REFUSED_REASONS).toContain('evidence-stale');
    expect(new Set(REFUSED_REASONS).size).toBe(REFUSED_REASONS.length);
    expect(new Set(DEFERRED_REASONS).size).toBe(DEFERRED_REASONS.length);
    expect(OUTCOME_REASONS).toHaveLength(21);
    expect(new Set(OUTCOME_REASONS).size).toBe(OUTCOME_REASONS.length);
  });

  it('matches the §5.1 fixed copy verbatim and maps every reason to one message', () => {
    expect(REASON_MESSAGES).toEqual({
      'stale-revision': 'Library changed. Review again.',
      'local-divergence': 'Local changes differ. Review again.',
      'pending-capture': 'Some changes are not synchronized yet. Synchronize, then try again.',
      'reader-busy': 'Close the reader and start a fresh action.',
      contention: 'Storage is busy. Start a fresh action.',
      'annotation-conflict': 'A highlight has two versions. Choose one.',
      'stale-review': 'This review is out of date. Review again.',
      'invalid-selection': 'Choose a displayed value or its deletion. Review again.',
      'invalid-locator': 'This reading position cannot be opened.',
      'content-absent': 'Download this book before continuing.',
      'already-present': 'This book is already on this device.',
      removed: strings.reasonRemoved,
      'book-conflict': 'This book has two versions. Choose one.',
      'not-recoverable': 'No verified remote copy is recorded. Keep the local copy.',
      'evidence-stale': 'Remote-copy verification is out of date. Verify again.',
      'only-known-copy': 'This may be the only copy. Keep it on this device.',
      unavailable: 'This action is unavailable.',
      cancelled: 'Action cancelled. Nothing was committed.',
      offline: 'Connection unavailable. Start a fresh action when connected.',
      'unsupported-content': 'This publication is unsupported or protected.',
      'journal-limit': 'Journal capacity reached. Nothing was changed.',
    });
    const reasons: readonly OutcomeReason[] = OUTCOME_REASONS;
    const mapped = new Set<string>();
    for (const reason of reasons) {
      const message = reasonMessage(reason);
      expect(message).toBe(REASON_MESSAGES[reason]);
      expect(message.length).toBeGreaterThan(0);
      expect(mapped.has(message)).toBe(false);
      mapped.add(message);
    }
    expect(mapped.size).toBe(reasons.length);
    expect(Object.keys(REASON_MESSAGES).sort()).toEqual([...reasons].sort());

    expect(APPLIED_MESSAGE).toBe('Applied.');
    expect(UNCHANGED_MESSAGE).toBe('Already up to date.');
    expect(GENERAL_INVALID_SELECTION_MESSAGE).toBe('This selection is invalid. Review again.');
    expect(selectionMessage(true)).toBe('Choose a displayed value or its deletion. Review again.');
    expect(selectionMessage(false)).toBe('This selection is invalid. Review again.');

    expect(outcomeMessage({ kind: 'applied', revision: 2 })).toBe('Applied.');
    expect(outcomeMessage({ kind: 'unchanged', revision: 2 })).toBe('Already up to date.');
    expect(outcomeMessage({ kind: 'deferred', reason: 'reader-busy' })).toBe(
      'Close the reader and start a fresh action.',
    );
    expect(outcomeMessage({ kind: 'refused', reason: 'evidence-stale' })).toBe(
      'Remote-copy verification is out of date. Verify again.',
    );
  });

  it('sources the removed reason from the catalog with no provider or note text', () => {
    expect(REASON_MESSAGES.removed).toBe(strings.reasonRemoved);
    expect(REASON_MESSAGES.removed).toBe(
      'This book was removed from the library. Restore it in Settings.',
    );
    expect(REASON_MESSAGES.removed).not.toMatch(
      /dropbox|webdav|provider|note|highlight|SELECT|sqlite/i,
    );
  });
});

describe('restore request wire contract', () => {
  it('round-trips camelCase fields and keeps AdoptRequest and closed vocabularies unchanged', () => {
    expect(encodeRestoreRequest(JSON.parse(JSON.stringify(restoreRequest)))).toEqual({
      input: restoreRequest,
    });
    const validated = validateRestoreRequest(JSON.parse(JSON.stringify(restoreRequest)));
    expect(validated).toEqual(restoreRequest);
    expect(Object.keys(validated).sort()).toEqual([
      'bookId',
      'expected',
      'leaseId',
      'operationId',
      'reviewedHeads',
      'revision',
    ]);
    expect(Object.keys(validated.expected).sort()).toEqual([
      'content',
      'metadata',
      'removed',
      'state',
    ]);

    expect(Object.keys(adoptRequest).sort()).toEqual([
      'bookId',
      'cfi',
      'deviceHeads',
      'deviceId',
      'expected',
      'leaseId',
      'progressId',
      'revision',
    ]);
    expect(validateAdoptRequest(adoptRequest)).toEqual(adoptRequest);
    expect(encodeAdoptRequest(adoptRequest)).toEqual({ input: adoptRequest });

    expect(DEFERRED_REASONS).toHaveLength(6);
    expect(REFUSED_REASONS).toHaveLength(15);
    expect(OUTCOME_REASONS).toHaveLength(21);
  });

  it('accepts 128 unique heads and boundary revisions', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const boundary: RestoreRequest = {
      ...restoreRequest,
      revision: max,
      expected: {
        ...expected,
        content: { kind: 'present', generation: max, byteLength: 1024 },
      },
      reviewedHeads: heads(128),
      operationId: headId(500),
    };
    const validated = validateRestoreRequest(boundary);
    expect(validated).toEqual(boundary);
    expect(validated.reviewedHeads).toHaveLength(128);
    expect(validateRestoreRequest({ ...restoreRequest, revision: 0 }).revision).toBe(0);
  });

  it('rejects unknown fields, malformed guards, invalid heads and malformed expected', () => {
    expectFailure(() => validateRestoreRequest({ ...restoreRequest, extra: 123 }), 'invalid-request');
    expectFailure(
      () => validateRestoreRequest({ ...restoreRequest, book_id: BOOK }),
      'invalid-request',
    );
    expectFailure(
      () => validateRestoreRequest({ ...restoreRequest, expected: { ...expected, extra: 123 } }),
      'invalid-request',
    );

    const badFingerprints = ['A'.repeat(64), 'a'.repeat(63), 'g'.repeat(64), SENTINELS[0], undefined];
    for (const bookId of badFingerprints) {
      expectFailure(
        () => validateRestoreRequest({ ...restoreRequest, bookId }),
        'invalid-request',
      );
    }
    const badRevisions = [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN, '7', undefined];
    for (const revision of badRevisions) {
      expectFailure(
        () => validateRestoreRequest({ ...restoreRequest, revision }),
        'invalid-request',
      );
    }
    for (const leaseId of ['not-a-uuid', '', undefined, `${LEASE_ID}x`]) {
      expectFailure(
        () => validateRestoreRequest({ ...restoreRequest, leaseId }),
        'invalid-request',
      );
    }
    for (const operationId of ['not-a-uuid', '', undefined, 42]) {
      expectFailure(
        () => validateRestoreRequest({ ...restoreRequest, operationId }),
        'invalid-request',
      );
    }

    expectFailure(
      () => validateRestoreRequest({ ...restoreRequest, reviewedHeads: [headId(1), headId(1)] }),
      'invalid-request',
    );
    expectFailure(
      () => validateRestoreRequest({ ...restoreRequest, reviewedHeads: [] }),
      'invalid-request',
    );
    expectFailure(
      () => validateRestoreRequest({ ...restoreRequest, reviewedHeads: [SENTINELS[0]] }),
      'invalid-request',
    );
    expectFailure(
      () => validateRestoreRequest({ ...restoreRequest, reviewedHeads: 'not-an-array' }),
      'invalid-request',
    );

    const malformedExpected: unknown[] = [
      undefined,
      null,
      { ...expected, removed: 'no' },
      { metadata: null, state: null, content: null },
      { ...expected, metadata: { ...metadata, id: OTHER_BOOK } },
      { ...expected, state: { ...state, id: OTHER_BOOK } },
      { ...expected, content: { kind: 'present', generation: 1, byteLength: 0 } },
    ];
    for (const malformed of malformedExpected) {
      expectFailure(
        () => validateRestoreRequest({ ...restoreRequest, expected: malformed }),
        'invalid-request',
      );
    }

    const limit = expectFailure(
      () => validateRestoreRequest({ ...restoreRequest, reviewedHeads: heads(129) }),
      'journal-limit',
    );
    expect(limit.message).toBe(REASON_MESSAGES['journal-limit']);
    expectFailure(
      () => validateRestoreRequest({ ...restoreRequest, revision: -1, reviewedHeads: heads(129) }),
      'invalid-request',
    );
    const missingLease: Record<string, unknown> = { ...restoreRequest };
    delete missingLease.leaseId;
    expectFailure(
      () => validateRestoreRequest({ ...missingLease, reviewedHeads: heads(129) }),
      'invalid-request',
    );
  });
});

describe('resume review fraction contract', () => {
  function reviewWithCandidate(candidate: Record<string, unknown>): unknown {
    return { ...resumeReview, candidates: [candidate] };
  }

  function candidate(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return { ...resumeReview.candidates[0], ...overrides };
  }

  it('accepts 0, 0.42, 1 and null fractions', () => {
    for (const fraction of [0, 0.42, 1, null]) {
      const review = { ...resumeReview, candidates: [{ ...resumeReview.candidates[0], fraction }] };
      expect(decodeResumeReview(JSON.parse(JSON.stringify(review)))).toEqual(review);
    }
  });

  it('rejects missing, out-of-range, over-precise, malformed and extra fields', () => {
    const missing = candidate();
    delete missing.fraction;
    expectFailure(() => decodeResumeReview(reviewWithCandidate(missing)), 'storage-error');
    expectFailure(
      () => decodeResumeReview({ ...resumeReview, candidates: [{ ...candidate(), fraction: undefined }] }),
      'storage-error',
    );
    const invalid = [-0.01, 1.01, 0.1234, Number.NaN, Infinity, '0.42', true, {}];
    for (const fraction of invalid) {
      expectFailure(() => decodeResumeReview(reviewWithCandidate(candidate({ fraction }))), 'storage-error');
    }
    expectFailure(
      () => decodeResumeReview(reviewWithCandidate(candidate({ extra: SENTINELS[0] }))),
      'storage-error',
    );
    expectFailure(
      () => decodeResumeReview({ ...resumeReview, extra: SENTINELS[0] }),
      'storage-error',
    );
  });
});

describe('request validation, bounds and first-failure precedence', () => {
  it('accepts valid boundary values: 128 heads, 2^53-1 and lowercase 64-hex', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const boundaryGuard: Guard = {
      ...guard,
      revision: max,
      expected: {
        ...expected,
        content: { kind: 'present', generation: max, byteLength: 1024 },
      },
    };
    expect(validateEvictRequest({ ...boundaryGuard, evidenceId: EVIDENCE_ID })).toEqual({
      ...boundaryGuard,
      evidenceId: EVIDENCE_ID,
    });
    expect(validateRemoveRequest({ ...guard, reviewedHeads: heads(128), operationId: headId(500) }))
      .toEqual({ ...guard, reviewedHeads: heads(128), operationId: headId(500) });
    expect(validateAdoptRequest({ ...adoptRequest, deviceHeads: heads(128) })).toEqual({
      ...adoptRequest,
      deviceHeads: heads(128),
    });
    expect(decodeOutcome({ kind: 'applied', revision: max })).toEqual({
      kind: 'applied',
      revision: max,
    });
    expect(decodeAvailability({ kind: 'absent', generation: max })).toEqual({
      kind: 'absent',
      generation: max,
    });
    expect(MAX_HEAD_SET).toBe(128);
    expect(MAX_JOURNAL_OPERATIONS).toBe(20000);
    expect(MAX_JOURNAL_BYTES).toBe(8 * 1024 * 1024);
  });

  it('rejects invalid fingerprints, non-UUID ids and malformed revisions/generations', () => {
    const badFingerprints = ['A'.repeat(64), 'a'.repeat(63), 'g'.repeat(64), SENTINELS[0]];
    for (const bookId of badFingerprints) {
      expectFailure(() => validateEvictRequest({ ...evictRequest, bookId }), 'invalid-request');
      expectFailure(() => validateVerifyRequest({ ...verifyRequest, bookId }), 'invalid-request');
    }
    expectFailure(() => validateEvictRequest({ ...evictRequest, leaseId: 'not-a-uuid' }), 'invalid-request');
    expectFailure(
      () => validateAnnotationRequest({ ...annotationRequest, highlightId: 'not-a-uuid' }),
      'invalid-request',
    );
    expectFailure(
      () => validateAdoptRequest({ ...adoptRequest, deviceId: 'not-a-uuid' }),
      'invalid-request',
    );
    expectFailure(
      () => validateVerifyRequest({ ...verifyRequest, bookHeadId: 'not-a-uuid' }),
      'invalid-request',
    );
    expectFailure(
      () => validateVerifyRequest({ ...verifyRequest, runId: 'bad run id with spaces' }),
      'invalid-request',
    );

    const invalidNumbers = [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN];
    for (const revision of invalidNumbers) {
      expectFailure(() => validateEvictRequest({ ...evictRequest, revision }), 'invalid-request');
      expectFailure(() => decodeOutcome({ kind: 'applied', revision }), 'storage-error');
    }
    for (const generation of invalidNumbers) {
      for (const content of [
        { kind: 'absent', generation },
        { kind: 'present', generation, byteLength: 1024 },
      ] as unknown[]) {
        expectFailure(
          () => validateEvictRequest({ ...evictRequest, expected: { ...expected, content } }),
          'invalid-request',
        );
      }
    }
    expectFailure(() => decodeAvailability({ kind: 'present', generation: 0, byteLength: -1 }), 'storage-error');
    expectFailure(() => validateInstallRequest({ ...installRequest, encoded: SENTINELS[2] }), 'invalid-request');
  });

  it('distinguishes malformed and duplicate heads from structurally valid journal limits', () => {
    const valid129 = heads(129);
    const duplicate = [...valid129.slice(0, 128), valid129[0] as string];
    const malformed = [...valid129.slice(0, 128), SENTINELS[0]];

    const malformedError = expectFailure(
      () => validateRemoveRequest({ ...removeRequest, reviewedHeads: malformed }),
      'invalid-request',
    );
    expect(malformedError.message).toBe('The sync request was rejected before it was sent.');
    expectFailure(
      () => validateRemoveRequest({ ...removeRequest, reviewedHeads: duplicate }),
      'invalid-request',
    );
    expectFailure(
      () => validateAnnotationRequest({ ...annotationRequest, reviewedHeads: duplicate }),
      'invalid-request',
    );
    expectFailure(
      () => validateAnnotationRequest({ ...annotationRequest, bookHeads: malformed }),
      'invalid-request',
    );
    expectFailure(
      () => validateAdoptRequest({ ...adoptRequest, deviceHeads: duplicate }),
      'invalid-request',
    );

    const limitCases: Array<() => unknown> = [
      () => validateRemoveRequest({ ...removeRequest, reviewedHeads: valid129 }),
      () => validateAnnotationRequest({ ...annotationRequest, reviewedHeads: valid129 }),
      () => validateAnnotationRequest({ ...annotationRequest, bookHeads: valid129 }),
      () => validateAdoptRequest({ ...adoptRequest, deviceHeads: valid129 }),
    ];
    for (const run of limitCases) {
      const error = expectFailure(run, 'journal-limit');
      expect(error.message).toBe(REASON_MESSAGES['journal-limit']);
    }
  });

  it('checks all structure before journal limits and rejects malformed fields as invalid-request', () => {
    const valid129 = heads(129);
    const overLimitWithBadRevision = { ...removeRequest, revision: -1, reviewedHeads: valid129 };
    expectFailure(() => validateRemoveRequest(overLimitWithBadRevision), 'invalid-request');
    const missingLease: Record<string, unknown> = { ...removeRequest };
    delete missingLease.leaseId;
    expectFailure(
      () => validateRemoveRequest({ ...missingLease, reviewedHeads: valid129 }),
      'invalid-request',
    );
    const overLimitMissingResolution = {
      ...annotationRequest,
      reviewedHeads: valid129,
      resolution: { operationId: headId(1) },
    };
    expectFailure(() => validateAnnotationRequest(overLimitMissingResolution), 'invalid-request');
    const overLimitBadMode = { ...adoptRequest, deviceHeads: valid129, cfi: 42 };
    expectFailure(() => validateAdoptRequest(overLimitBadMode), 'invalid-request');

    expectFailure(
      () => validateRemoveRequest({ ...removeRequest, reviewedHeads: 'not-an-array' }),
      'invalid-request',
    );
    expectFailure(
      () => validateProjectRequest({
        ...projectLive,
        kind: 'live',
        highlightHeads: 'not-an-array',
      }),
      'invalid-request',
    );
    expectFailure(
      () => validateAnnotationRequest({
        ...annotationRequest,
        resolution: { operationId: headId(1), value: { ...highlight, section: -1 } },
      }),
      'invalid-request',
    );
    expectFailure(() => validateEvictRequest({ ...evictRequest, expected: { ...expected, removed: 'no' } }), 'invalid-request');
    expectFailure(() => validateVerifyRequest({ ...verifyRequest, runId: undefined }), 'invalid-request');
    expectFailure(
      () => validateProjectRequest({ ...projectLive, kind: 'future' }),
      'invalid-request',
    );
    expectFailure(
      () => validateAcquireLeaseRequest({ bookId: BOOK, mode: 'admin' }),
      'invalid-request',
    );
  });

  it('applies append capacity limits as journal-limit', () => {
    expect(() => validateJournalCapacity(MAX_JOURNAL_OPERATIONS, MAX_JOURNAL_BYTES)).not.toThrow();
    expectFailure(
      () => validateJournalCapacity(MAX_JOURNAL_OPERATIONS + 1, 0),
      'journal-limit',
    );
    expectFailure(
      () => validateJournalCapacity(0, MAX_JOURNAL_BYTES + 1),
      'journal-limit',
    );
    expectFailure(() => validateJournalCapacity(-1, 0), 'invalid-request');
    expectFailure(() => validateJournalCapacity(0, 1.5), 'invalid-request');
  });

  it('never echoes sentinel note, path, SQL or provider text in any error message', () => {
    const runs: Array<() => unknown> = [
      () => decodeOutcome({ kind: 'future', reason: SENTINELS[0] }),
      () => decodeOutcome({ kind: 'deferred', reason: SENTINELS[2] }),
      () => decodeOutcome({ kind: 'refused', reason: SENTINELS[3] }),
      () => validateProjectRequest({ ...projectLive, kind: SENTINELS[3] }),
      () => validateRemoveRequest({ ...removeRequest, reviewedHeads: [SENTINELS[1]] }),
      () => decodeLeaseReply({ kind: 'acquired', leaseId: SENTINELS[0] }),
      () => decodeCatalogItem({ ...catalogItem, recoverability: { kind: SENTINELS[3] } }),
      () => decodeLocatorResolution({ kind: 'resolved', cfi: SENTINELS[1].repeat(1000) }),
      () => decodeAnnotationReview({
        ...annotationReview,
        alternatives: [
          {
            operationId: headId(1),
            value: { ...highlight, note: SENTINELS[0], text: SENTINELS[2] },
            provenance: { parents: ['bad-parent'], declaredCreatedAt: SENTINELS[3] },
          },
        ],
      }),
    ];
    for (const run of runs) {
      const error = failure(run);
      for (const sentinel of SENTINELS) expect(error.message).not.toContain(sentinel);
      expect(error.message).not.toMatch(/SELECT|FROM|sqlite|dropbox|webdav/i);
    }
  });
});

describe('decoders reject unknown variants and malformed replies as storage-error', () => {
  it('rejects unknown outcome variants, cross-category reasons and missing fields', () => {
    const storage = expectFailure(
      () => decodeOutcome({ kind: 'deferred', reason: 'offline' }),
      'storage-error',
    );
    expect(storage.message).toBe('The local settings store reported a failure; retry the operation.');
    expectFailure(() => decodeOutcome({ kind: 'refused', reason: 'contention' }), 'storage-error');
    expectFailure(() => decodeOutcome({ kind: 'future' }), 'storage-error');
    expectFailure(() => decodeOutcome({ kind: 'applied' }), 'storage-error');
    expectFailure(() => decodeOutcome({ kind: 'unchanged', revision: -1 }), 'storage-error');
    expect(
      decodeOutcome({ kind: 'deferred', reason: 'annotation-conflict', extra: SENTINELS[0] }),
    ).toEqual({ kind: 'deferred', reason: 'annotation-conflict' });
  });

  it('rejects malformed arrays, missing fields, duplicate heads and over-limit reply heads', () => {
    expectFailure(() => decodeBookReview({ ...bookReview, heads: 'not-an-array' }), 'storage-error');
    expectFailure(() => decodeBookReview({ ...bookReview, heads: [headId(1), headId(1)] }), 'storage-error');
    expectFailure(() => decodeBookReview({ ...bookReview, heads: heads(129) }), 'storage-error');
    expectFailure(() => decodeBookReview({ ...bookReview, expected: { ...expected, removed: undefined } }), 'storage-error');
    expectFailure(
      () => decodePublicationResult({ ...publicationResult, entities: 'not-an-array' }),
      'storage-error',
    );
    expectFailure(
      () => decodeMaterializationReport({ ...report, publications: 'not-an-array' }),
      'storage-error',
    );
    expectFailure(
      () => decodeAnnotationReview({ ...annotationReview, alternatives: 'not-an-array' }),
      'storage-error',
    );
    expectFailure(
      () => decodeAnnotationReview({
        ...annotationReview,
        alternatives: [
          {
            operationId: headId(3),
            value: { ...highlight, id: OTHER_BOOK },
            provenance: { parents: [], declaredCreatedAt: null },
          },
        ],
      }),
      'storage-error',
    );
    expectFailure(
      () => decodeResumeReview({ ...resumeReview, candidates: [{ ...resumeReview.candidates[0], declaredReadAt: 'not-a-date' }] }),
      'storage-error',
    );
    expectFailure(
      () => decodeCatalogReply({ ...catalogReply, items: [{ ...catalogItem, removed: undefined }] }),
      'storage-error',
    );
    expectFailure(() => decodeLeaseReply({ kind: 'deferred', reason: 'stale-revision' }), 'storage-error');
    expectFailure(() => decodeLeaseReply({ kind: 'acquired' }), 'storage-error');
    expectFailure(() => decodeLocatorResolution({ kind: 'future' }), 'storage-error');
    expectFailure(() => decodeWriteLeasedStateReply({ saved: false }), 'storage-error');
    expectFailure(() => decodeReleaseReply({ released: 'yes' }), 'storage-error');
    expectFailure(() => decodeReadingState({ ...state, highlights: [{ ...highlight, id: 'bad' }] }), 'storage-error');
  });

  it('accepts every closed outcome reason through decodeOutcome', () => {
    for (const reason of DEFERRED_REASONS) {
      expect(decodeOutcome({ kind: 'deferred', reason })).toEqual({ kind: 'deferred', reason });
    }
    for (const reason of REFUSED_REASONS) {
      expect(decodeOutcome({ kind: 'refused', reason })).toEqual({ kind: 'refused', reason });
    }
  });
});

describe('semantic expected-row comparison', () => {
  it('compares values semantically, including reordered highlight arrays and object keys', () => {
    const highlightB: Highlight = {
      ...highlight,
      id: '55555555-5555-4555-8555-555555555555',
      text: 'Second passage.',
    };
    const left: Expected = {
      metadata: { ...metadata },
      state: { ...state, highlights: [highlight, highlightB] },
      content: presentContent,
      removed: false,
    };
    const right: Expected = {
      removed: false,
      content: { byteLength: 1024, generation: 2, kind: 'present' },
      state: {
        wordsPerMinute: 225,
        highlights: [{ ...highlightB }, { ...highlight }],
        cfi: 'epubcfi(/6/4)',
        id: BOOK,
      },
      metadata: { filename: 'sample.epub', author: 'Sample Author', title: 'Sample Book', id: BOOK },
    };
    expect(sameExpected(left, right)).toBe(true);
    expect(sameReadingState(left.state, right.state)).toBe(true);
    expect(sameBookMetadata(left.metadata, right.metadata)).toBe(true);
    expect(sameHighlight(highlight, { ...highlight })).toBe(true);
    expect(sameHighlight(null, null)).toBe(true);
    expect(sameHighlight(highlight, null)).toBe(false);
    expect(sameHighlight(highlight, { ...highlight, note: 'Edited note.' })).toBe(false);
  });

  it('distinguishes absent state/content from a default state or explicit absence', () => {
    const defaultState: ReadingState = {
      id: BOOK,
      cfi: null,
      highlights: [],
      wordsPerMinute: 225,
    };
    const absentExpected: Expected = {
      metadata: null,
      state: null,
      content: null,
      removed: false,
    };
    const defaultExpected: Expected = {
      metadata: null,
      state: defaultState,
      content: null,
      removed: false,
    };
    const absentContentExpected: Expected = {
      metadata: null,
      state: null,
      content: { kind: 'absent', generation: 0 },
      removed: false,
    };
    expect(sameExpected(absentExpected, absentExpected)).toBe(true);
    expect(sameExpected(absentExpected, defaultExpected)).toBe(false);
    expect(sameExpected(absentExpected, absentContentExpected)).toBe(false);
    expect(sameReadingState(null, defaultState)).toBe(false);
    expect(sameReadingState(null, null)).toBe(true);
    expect(sameBookMetadata(null, metadata)).toBe(false);
  });
});

describe('purity', () => {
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
      /svelte|@tauri-apps|sqlite|provider-sdk|provider-session|native-http|native-repository|publication-providers/i.test(
        specifier,
      ),
    );
  }

  it('has no runtime Svelte, Tauri, SQLite or provider-SDK import', () => {
    const source = readFileSync(new URL('./materialization-contract.ts', import.meta.url), 'utf8');
    const runtime = runtimeSpecifiers(source);
    expect(runtime).not.toContain('svelte');
    expect(runtime).not.toContain('@tauri-apps/api/core');
    expect(forbiddenRuntimeSpecifiers(source)).toEqual([]);
    expect(source).toMatch(/^import type .* from '\.\.\/model';$/m);
    expect(source).not.toMatch(/@tauri-apps|\bsqlite\b|\bdocument\.|\bwindow\./i);
    expect(source).toMatch(/^\/\* SPDX-License-Identifier: MPL-2\.0 \*\/$/m);
  });

  it('proves the import detector catches a deliberately forbidden fixture', () => {
    const fixture = [
      "import { invoke } from '@tauri-apps/api/core';",
      "import { writable } from 'svelte/store';",
      "import Database from 'sqlite';",
      "import { provider } from './provider-sdk';",
      "import type { BookMetadata } from '../model';",
      "import { messageFor } from './settings';",
    ].join('\n');
    expect(forbiddenRuntimeSpecifiers(fixture)).toEqual([
      '@tauri-apps/api/core',
      'svelte/store',
      'sqlite',
      './provider-sdk',
    ]);
  });
});

describe('reading-state fraction', () => {
  it('survives decode and the leased-write encode, and stays absent when unknown', () => {
    const read = { ...state, fraction: 0.4 };
    expect(decodeReadingState(read)).toEqual(read);
    const request = { leaseId: '00000000-0000-4000-8000-000000000001', state: read };
    expect(encodeWriteLeasedStateRequest(request).input.state).toEqual(read);
    expect(Object.hasOwn(decodeReadingState(state), 'fraction')).toBe(false);
  });

  it('makes states that differ only in fraction unequal', () => {
    expect(sameReadingState({ ...state, fraction: 0.4 }, { ...state, fraction: 0.5 })).toBe(false);
    expect(sameReadingState({ ...state, fraction: 0 }, state)).toBe(false);
    expect(sameReadingState({ ...state, fraction: 0.4 }, { ...state, fraction: 0.4 })).toBe(true);
  });

  it.each(['x', 2, -0.001, 0.1234, Number.NaN, null, {}])(
    'reads a malformed stored value (%s) as absent and refuses to write it',
    fraction => {
      expect(decodeReadingState({ ...state, fraction })).toEqual(state);
      const request = { leaseId: '00000000-0000-4000-8000-000000000001', state: { ...state, fraction } };
      expectFailure(() => encodeWriteLeasedStateRequest(request), 'invalid-request');
    },
  );
});
