/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { BookMetadata, Highlight, ReadingState } from '../model';
import { encodeJournal, type Journal, type Operation } from './journal';
import {
  ContractError,
  MAX_HEAD_SET,
  MAX_JOURNAL_BYTES,
  MAX_JOURNAL_OPERATIONS,
  type AnnotationReview,
  type Expected,
  type RefusedReason,
} from './materialization-contract';
import {
  ANNOTATION_PROVENANCE_LABEL,
  planAnnotationResolution,
  planAnnotationReview,
  conflictedHighlights,
} from './annotation-review';

const BOOK = 'a'.repeat(64);
const OTHER_BOOK = 'b'.repeat(64);
const HIGHLIGHT = '11111111-1111-4111-8111-111111111111';
const OTHER_HIGHLIGHT = '22222222-2222-4222-8222-222222222222';

function uuid(index: number): string {
  return `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
}

const metadata: BookMetadata = {
  id: BOOK,
  title: 'Sample Book',
  author: 'Sample Author',
  filename: 'sample.epub',
};

const state: ReadingState = {
  id: BOOK,
  cfi: 'epubcfi(/6/4)',
  highlights: [],
  wordsPerMinute: 225,
};

const expected: Expected = {
  metadata,
  state,
  content: { kind: 'present', generation: 1, byteLength: 1024 },
  removed: false,
};

const BOOK_HEAD_ID = uuid(900);

function bookOperation(
  value: Omit<BookMetadata, 'id'> | null = {
    title: metadata.title,
    author: metadata.author,
    filename: metadata.filename,
  },
  id: string = BOOK_HEAD_ID,
  parents: string[] = [],
): Operation {
  return { id, parents, kind: 'book', bookId: BOOK, value };
}

function highlight(overrides: Partial<Highlight> = {}): Highlight {
  return {
    id: HIGHLIGHT,
    cfi: 'epubcfi(/6/4!/4/2/1:0)',
    section: 1,
    chapter: 'Chapter One',
    offset: 12,
    text: 'Quoted passage.',
    note: 'Private note.',
    createdAt: '2026-12-13T10:00:00Z',
    ...overrides,
  };
}

function highlightOperation(
  id: string,
  value: Highlight | null,
  parents: string[] = [],
  highlightId: string = HIGHLIGHT,
): Operation {
  return {
    id,
    parents,
    kind: 'highlight',
    bookId: BOOK,
    highlightId,
    value,
  };
}

function rawJournal(operations: Operation[]): Journal {
  return { version: 2, operations };
}

function requireReview(input: {
  journal: Journal;
  bookId?: string;
  highlightId?: string;
  revision?: number;
  expected?: Expected;
}): AnnotationReview {
  const review = planAnnotationReview({
    journal: input.journal,
    bookId: input.bookId ?? BOOK,
    highlightId: input.highlightId ?? HIGHLIGHT,
    revision: input.revision ?? 7,
    expected: input.expected ?? expected,
  });
  if (review === null) throw new Error('expected an annotation review');
  return review;
}

interface ConflictFixture {
  journal: Journal;
  review: AnnotationReview;
  liveA: Highlight;
  liveB: Highlight;
  rootParent: string;
  headIds: {
    deleted: string;
    liveA: string;
    liveB: string;
  };
}

function conflictFixture(): ConflictFixture {
  const rootParent = uuid(1);
  const deleted = uuid(2);
  const liveAId = uuid(3);
  const liveBId = uuid(4);
  const rootValue = highlight({ note: 'Initial shared note.' });
  const liveA = highlight({
    text: 'Alternative A excerpt.',
    note: 'Alternative A note.',
    createdAt: '2026-12-13T20:00:00Z',
  });
  const liveB = highlight({
    text: 'Alternative B excerpt.',
    note: 'Alternative B note.',
    createdAt: '2026-12-13T08:00:00Z',
  });
  const journal = rawJournal([
    bookOperation(),
    highlightOperation(rootParent, rootValue),
    highlightOperation(liveAId, liveA, [rootParent]),
    highlightOperation(deleted, null, [rootParent]),
    highlightOperation(liveBId, liveB, [rootParent]),
  ]);
  const review = requireReview({ journal, revision: 42 });
  return {
    journal,
    review,
    liveA,
    liveB,
    rootParent,
    headIds: { deleted, liveA: liveAId, liveB: liveBId },
  };
}

function twoLiveFixture(): ConflictFixture {
  const rootParent = uuid(21);
  const liveAId = uuid(22);
  const liveBId = uuid(23);
  const rootValue = highlight({ note: 'Root note.' });
  const liveA = highlight({
    text: 'Live A excerpt.',
    note: 'Live A note.',
    createdAt: '2026-12-13T11:00:00Z',
  });
  const liveB = highlight({
    text: 'Live B excerpt.',
    note: 'Live B note.',
    createdAt: '2026-12-13T12:00:00Z',
  });
  const journal = rawJournal([
    bookOperation(),
    highlightOperation(rootParent, rootValue),
    highlightOperation(liveAId, liveA, [rootParent]),
    highlightOperation(liveBId, liveB, [rootParent]),
  ]);
  const review = requireReview({ journal, revision: 6 });
  return {
    journal,
    review,
    liveA,
    liveB,
    rootParent,
    headIds: { deleted: uuid(24), liveA: liveAId, liveB: liveBId },
  };
}

function expectRefused(
  result: ReturnType<typeof planAnnotationResolution>,
  reason: RefusedReason,
): void {
  expect(result.kind).toBe('refused');
  if (result.kind !== 'refused') throw new Error('expected a refusal result');
  expect(result.reason).toBe(reason);
  expect('operation' in result).toBe(false);
  expect('reviewedHeads' in result).toBe(false);
}

function expectContractFailure(
  run: () => unknown,
  code: ContractError['code'],
): ContractError {
  try {
    run();
  } catch (error) {
    if (error instanceof ContractError) {
      expect(error.code).toBe(code);
      return error;
    }
    throw error;
  }
  throw new Error('expected a ContractError');
}

function manyHeadJournal(count: number): {
  journal: Journal;
  headIds: string[];
  values: Map<string, Highlight>;
} {
  const ids = Array.from({ length: count }, (_, index) => uuid(1000 + index));
  const values = new Map<string, Highlight>();
  const operations: Operation[] = [bookOperation()];
  for (const id of ids) {
    const value = highlight({
      note: `Note for ${id}.`,
      createdAt: '2026-12-13T10:00:00Z',
    });
    values.set(id, value);
    operations.push(highlightOperation(id, value));
  }
  return { journal: rawJournal(operations), headIds: [...ids].sort(), values };
}

function reviewForManyHeads(
  headIds: string[],
  values: Map<string, Highlight>,
  revision: number,
): AnnotationReview {
  return {
    bookId: BOOK,
    revision,
    heads: [BOOK_HEAD_ID],
    expected,
    highlightId: HIGHLIGHT,
    highlightHeads: [...headIds],
    alternatives: headIds.map(id => {
      const value = values.get(id);
      if (!value) throw new Error('missing fixture value');
      return {
        operationId: id,
        value,
        provenance: { parents: [], declaredCreatedAt: value.createdAt },
      };
    }),
  };
}

function hugeOperationCountJournal(): {
  journal: Journal;
  liveA: Highlight;
  liveB: Highlight;
  liveAId: string;
  liveBId: string;
} {
  const liveAId = uuid(3);
  const liveBId = uuid(4);
  const liveA = highlight({ text: 'Live A.', note: 'Live A note.' });
  const liveB = highlight({ text: 'Live B.', note: 'Live B note.' });
  const operations: Operation[] = [
    bookOperation(),
    highlightOperation(liveAId, liveA),
    highlightOperation(liveBId, liveB),
  ];
  const fillerCount = MAX_JOURNAL_OPERATIONS - operations.length;
  for (let index = 0; index < fillerCount; index += 1) {
    const deviceId = uuid(100000 + index);
    operations.push({
      id: uuid(200000 + index),
      parents: [],
      kind: 'progress',
      bookId: BOOK,
      deviceId,
      value: { cfi: null, wordsPerMinute: 225, readAt: '2026-12-13T10:00:00Z' },
    });
  }
  return { journal: rawJournal(operations), liveA, liveB, liveAId, liveBId };
}

function oversizedJournal(): {
  journal: Journal;
  liveA: Highlight;
  liveB: Highlight;
  liveAId: string;
  liveBId: string;
} {
  const liveAId = uuid(3);
  const liveBId = uuid(4);
  const liveA = highlight({ text: 'Live A.', note: 'Live A note.' });
  const liveB = highlight({ text: 'Live B.', note: 'Live B note.' });
  const operations: Operation[] = [
    bookOperation(),
    highlightOperation(liveAId, liveA),
    highlightOperation(liveBId, liveB),
  ];
  const fillerCount = Math.ceil(MAX_JOURNAL_BYTES / 400_000) + 2;
  for (let index = 0; index < fillerCount; index += 1) {
    operations.push(
      highlightOperation(
        uuid(300000 + index),
        {
          id: OTHER_HIGHLIGHT,
          cfi: 'epubcfi(/6/4!/4/2/1:0)',
          section: 1,
          chapter: 'Chapter One',
          offset: 0,
          text: 'x'.repeat(200_000),
          note: 'y'.repeat(200_000),
          createdAt: '2026-12-13T10:00:00Z',
        },
        [],
        OTHER_HIGHLIGHT,
      ),
    );
  }
  return { journal: rawJournal(operations), liveA, liveB, liveAId, liveBId };
}

describe('annotation review alternatives and factual provenance', () => {
  it('lists every head and alternative including deletion, complete ids and declared provenance', () => {
    const fixture = conflictFixture();
    const { review } = fixture;
    const sortedHeads = [
      fixture.headIds.deleted,
      fixture.headIds.liveA,
      fixture.headIds.liveB,
    ].sort();

    expect(review.bookId).toBe(BOOK);
    expect(review.revision).toBe(42);
    expect(review.expected).toEqual(expected);
    expect(review.highlightId).toBe(HIGHLIGHT);
    expect(review.heads).toEqual([BOOK_HEAD_ID]);
    expect(review.highlightHeads).toEqual(sortedHeads);
    expect(review.alternatives.map(alternative => alternative.operationId)).toEqual(sortedHeads);

    const liveAAlternative = review.alternatives.find(
      alternative => alternative.operationId === fixture.headIds.liveA,
    );
    const liveBAlternative = review.alternatives.find(
      alternative => alternative.operationId === fixture.headIds.liveB,
    );
    const deletedAlternative = review.alternatives.find(
      alternative => alternative.operationId === fixture.headIds.deleted,
    );
    expect(liveAAlternative?.value).toEqual(fixture.liveA);
    expect(liveBAlternative?.value).toEqual(fixture.liveB);
    expect(deletedAlternative?.value).toBeNull();

    expect(liveAAlternative?.value?.cfi).toBe(fixture.liveA.cfi);
    expect(liveAAlternative?.value?.text).toBe(fixture.liveA.text);
    expect(liveAAlternative?.value?.note).toBe(fixture.liveA.note);
    expect(liveAAlternative?.provenance).toEqual({
      parents: [fixture.rootParent],
      declaredCreatedAt: fixture.liveA.createdAt,
    });
    expect(liveBAlternative?.provenance).toEqual({
      parents: [fixture.rootParent],
      declaredCreatedAt: fixture.liveB.createdAt,
    });
    expect(deletedAlternative?.provenance).toEqual({
      parents: [fixture.rootParent],
      declaredCreatedAt: null,
    });

    expect(Object.keys(review).sort()).toEqual([
      'alternatives',
      'bookId',
      'expected',
      'heads',
      'highlightHeads',
      'highlightId',
      'revision',
    ]);
    expect(JSON.stringify(review)).not.toMatch(/selected|chosen|preferred/i);
    expect(ANNOTATION_PROVENANCE_LABEL).toMatch(/declared metadata/i);
    expect(ANNOTATION_PROVENANCE_LABEL).toMatch(/never orders, ranks or selects/i);
  });

  it('orders alternatives by operation id, never by declared time or arrival order', () => {
    const rootParent = uuid(1);
    const earlyId = uuid(2);
    const lateId = uuid(3);
    const early = highlight({ createdAt: '2026-12-13T01:00:00Z', note: 'Early timestamp.' });
    const late = highlight({ createdAt: '2026-12-13T23:00:00Z', note: 'Late timestamp.' });
    const journal = rawJournal([
      highlightOperation(lateId, late, [rootParent]),
      bookOperation(),
      highlightOperation(rootParent, highlight(), []),
      highlightOperation(earlyId, early, [rootParent]),
    ]);
    const review = requireReview({ journal });
    expect(review.alternatives.map(alternative => alternative.operationId)).toEqual([
      earlyId,
      lateId,
    ]);
    expect(review.alternatives[0]?.value?.note).toBe('Early timestamp.');
  });

  it('produces no conflict review for a sole highlight head or absent highlight', () => {
    const soleJournal = rawJournal([
      bookOperation(),
      highlightOperation(uuid(2), highlight()),
    ]);
    expect(
      planAnnotationReview({
        journal: soleJournal,
        bookId: BOOK,
        highlightId: HIGHLIGHT,
        revision: 3,
        expected,
      }),
    ).toBeNull();
    expect(
      planAnnotationReview({
        journal: rawJournal([bookOperation()]),
        bookId: BOOK,
        highlightId: HIGHLIGHT,
        revision: 3,
        expected,
      }),
    ).toBeNull();
  });

  it('does not expose note, anchor or quote text for a removed publication', () => {
    const fixture = conflictFixture();
    expect(
      planAnnotationReview({
        journal: fixture.journal,
        bookId: BOOK,
        highlightId: HIGHLIGHT,
        revision: 42,
        expected: { ...expected, removed: true },
      }),
    ).toBeNull();
  });

  it('returns the same deterministic review for reordered journal operations', () => {
    const fixture = conflictFixture();
    const reversed = rawJournal([...fixture.journal.operations].reverse());
    expect(requireReview({ journal: reversed, revision: 42 })).toEqual(fixture.review);
  });
});

describe('exact-head annotation resolution planning', () => {
  it('selects a semantically equal displayed live value with exact reviewed parents and fresh UUID', () => {
    const fixture = conflictFixture();
    const operationId = uuid(500);
    const reorderedSelection: Highlight = {
      createdAt: fixture.liveA.createdAt,
      note: fixture.liveA.note,
      text: fixture.liveA.text,
      offset: fixture.liveA.offset,
      chapter: fixture.liveA.chapter,
      section: fixture.liveA.section,
      cfi: fixture.liveA.cfi,
      id: fixture.liveA.id,
    };
    const result = planAnnotationResolution({
      journal: fixture.journal,
      review: fixture.review,
      bookId: BOOK,
      highlightId: HIGHLIGHT,
      revision: 42,
      operationId,
      value: reorderedSelection,
    });
    expect(result.kind).toBe('resolution');
    if (result.kind !== 'resolution') throw new Error('expected resolution plan');
    const sortedHeads = [
      fixture.headIds.deleted,
      fixture.headIds.liveA,
      fixture.headIds.liveB,
    ].sort();
    expect(result.operation.id).toBe(operationId);
    expect(result.operation.id).not.toBe(reorderedSelection.id);
    expect(result.operation.parents).toEqual(sortedHeads);
    expect(result.operation.kind).toBe('highlight');
    expect(result.operation.bookId).toBe(BOOK);
    expect(result.operation.highlightId).toBe(HIGHLIGHT);
    expect(result.operation.value).toEqual(fixture.liveA);
    expect(result.reviewedHeads).toEqual(sortedHeads);
    expect(result.bookHeads).toEqual([BOOK_HEAD_ID]);
    expect(result.revision).toBe(42);
  });

  it('permits explicit deletion even when no displayed head is a deletion', () => {
    const fixture = twoLiveFixture();
    const result = planAnnotationResolution({
      journal: fixture.journal,
      review: fixture.review,
      bookId: BOOK,
      highlightId: HIGHLIGHT,
      revision: 6,
      operationId: uuid(501),
      value: null,
    });
    expect(result.kind).toBe('resolution');
    if (result.kind !== 'resolution') throw new Error('expected resolution plan');
    expect(result.operation.value).toBeNull();
    expect(result.operation.parents).toEqual(
      [fixture.headIds.liveA, fixture.headIds.liveB].sort(),
    );
    expect(result.operation.parents).toHaveLength(2);
  });

  it('accepts reordered head sets, alternatives and journal operations with identical cardinality checks', () => {
    const fixture = conflictFixture();
    const reorderedReview: AnnotationReview = {
      ...fixture.review,
      heads: [...fixture.review.heads].reverse(),
      highlightHeads: [...fixture.review.highlightHeads].reverse(),
      alternatives: [...fixture.review.alternatives].reverse(),
    };
    const reversedJournal = rawJournal([...fixture.journal.operations].reverse());
    const operationId = uuid(502);
    const result = planAnnotationResolution({
      journal: reversedJournal,
      review: reorderedReview,
      bookId: BOOK,
      highlightId: HIGHLIGHT,
      revision: 42,
      operationId,
      value: fixture.liveB,
    });
    expect(result.kind).toBe('resolution');
    if (result.kind !== 'resolution') throw new Error('expected resolution plan');
    expect(result.operation.parents).toEqual(
      [
        fixture.headIds.deleted,
        fixture.headIds.liveA,
        fixture.headIds.liveB,
      ].sort(),
    );
    expect(result.operation.value).toEqual(fixture.liveB);
  });

  it('rejects edited or synthesized selections as invalid-selection without a plan', () => {
    const fixture = conflictFixture();
    const editedValues: Highlight[] = [
      { ...fixture.liveA, text: 'Edited quoted text.' },
      { ...fixture.liveA, cfi: 'epubcfi(/6/6!/4/2/1:0)' },
      { ...fixture.liveA, text: 'Edited excerpt.' },
      { ...fixture.liveA, offset: fixture.liveA.offset + 1 },
      { ...fixture.liveA, createdAt: '2026-12-14T00:00:00Z' },
      { ...fixture.liveA, note: 'Edited note.' },
      {
        ...fixture.liveA,
        text: 'Completely synthesized.',
        note: 'Completely synthesized note.',
        cfi: 'epubcfi(/6/8!/4/2/1:0)',
      },
    ];
    for (const value of editedValues) {
      const result = planAnnotationResolution({
        journal: fixture.journal,
        review: fixture.review,
        bookId: BOOK,
        highlightId: HIGHLIGHT,
        revision: 42,
        operationId: uuid(503),
        value,
      });
      expectRefused(result, 'invalid-selection');
    }
    const wrongHighlight = planAnnotationResolution({
      journal: fixture.journal,
      review: fixture.review,
      bookId: BOOK,
      highlightId: HIGHLIGHT,
      revision: 42,
      operationId: uuid(504),
      value: { ...fixture.liveA, id: OTHER_HIGHLIGHT },
    });
    expectRefused(wrongHighlight, 'invalid-selection');
  });

  it('rejects stale revision, changed heads, partial, duplicate, forged heads and tampered alternatives', () => {
    const fixture = conflictFixture();
    const baseInput = {
      journal: fixture.journal,
      review: fixture.review,
      bookId: BOOK,
      highlightId: HIGHLIGHT,
      revision: 42,
      operationId: uuid(505),
      value: fixture.liveA,
    };

    expectRefused(
      planAnnotationResolution({ ...baseInput, revision: 43 }),
      'stale-review',
    );

    const extraHeadId = uuid(777);
    const changedJournal = rawJournal([
      ...fixture.journal.operations,
      highlightOperation(extraHeadId, highlight({ text: 'Concurrent head.' }), [
        fixture.rootParent,
      ]),
    ]);
    expectRefused(
      planAnnotationResolution({ ...baseInput, journal: changedJournal }),
      'stale-review',
    );

    const partialReview: AnnotationReview = {
      ...fixture.review,
      highlightHeads: fixture.review.highlightHeads.slice(0, -1),
    };
    expectRefused(
      planAnnotationResolution({ ...baseInput, review: partialReview }),
      'stale-review',
    );

    const duplicateHeadsReview: AnnotationReview = {
      ...fixture.review,
      highlightHeads: [
        ...fixture.review.highlightHeads,
        fixture.review.highlightHeads[0] ?? uuid(778),
      ],
    };
    expectRefused(
      planAnnotationResolution({ ...baseInput, review: duplicateHeadsReview }),
      'stale-review',
    );

    const forgedHeadReview: AnnotationReview = {
      ...fixture.review,
      highlightHeads: [...fixture.review.highlightHeads, extraHeadId].sort(),
      alternatives: [
        ...fixture.review.alternatives,
        {
          operationId: extraHeadId,
          value: highlight({ text: 'Forged head.' }),
          provenance: { parents: [], declaredCreatedAt: '2026-12-13T10:00:00Z' },
        },
      ],
    };
    expectRefused(
      planAnnotationResolution({ ...baseInput, review: forgedHeadReview }),
      'stale-review',
    );

    const omittedAlternativeReview: AnnotationReview = {
      ...fixture.review,
      alternatives: fixture.review.alternatives.slice(0, -1),
    };
    expectRefused(
      planAnnotationResolution({ ...baseInput, review: omittedAlternativeReview }),
      'stale-review',
    );

    const forgedAlternativeReview: AnnotationReview = {
      ...fixture.review,
      alternatives: fixture.review.alternatives.map(alternative =>
        alternative.operationId === fixture.headIds.liveB
          ? { ...alternative, value: highlight({ text: 'Tampered alternative value.' }) }
          : alternative,
      ),
    };
    expectRefused(
      planAnnotationResolution({ ...baseInput, review: forgedAlternativeReview }),
      'stale-review',
    );

    const forgedProvenanceReview: AnnotationReview = {
      ...fixture.review,
      alternatives: fixture.review.alternatives.map(alternative =>
        alternative.operationId === fixture.headIds.deleted
          ? {
              ...alternative,
              provenance: {
                ...alternative.provenance,
                declaredCreatedAt: '2026-12-13T10:00:00Z',
              },
            }
          : alternative,
      ),
    };
    expectRefused(
      planAnnotationResolution({ ...baseInput, review: forgedProvenanceReview }),
      'stale-review',
    );

    const duplicateAlternativeReview: AnnotationReview = {
      ...fixture.review,
      alternatives: [
        ...fixture.review.alternatives,
        fixture.review.alternatives[0] ?? {
          operationId: uuid(779),
          value: null,
          provenance: { parents: [], declaredCreatedAt: null },
        },
      ],
    };
    expectRefused(
      planAnnotationResolution({ ...baseInput, review: duplicateAlternativeReview }),
      'stale-review',
    );
  });

  it('rejects wrong publication, wrong highlight and reused operation ids without a plan', () => {
    const fixture = conflictFixture();
    const baseInput = {
      journal: fixture.journal,
      review: fixture.review,
      bookId: BOOK,
      highlightId: HIGHLIGHT,
      revision: 42,
      operationId: uuid(506),
      value: fixture.liveA,
    };
    expectRefused(
      planAnnotationResolution({ ...baseInput, bookId: OTHER_BOOK }),
      'invalid-selection',
    );
    expectRefused(
      planAnnotationResolution({ ...baseInput, highlightId: OTHER_HIGHLIGHT }),
      'invalid-selection',
    );
    expectRefused(
      planAnnotationResolution({
        ...baseInput,
        operationId: fixture.headIds.liveA,
      }),
      'invalid-selection',
    );
    expectRefused(
      planAnnotationResolution({ ...baseInput, operationId: BOOK_HEAD_ID }),
      'invalid-selection',
    );
  });

  it('refuses conflicted or removed book heads with closed outcomes', () => {
    const fixture = conflictFixture();
    const secondBookHeadId = uuid(901);
    const conflictedJournal = rawJournal([
      ...fixture.journal.operations,
      bookOperation(
        {
          title: 'Competing title',
          author: metadata.author,
          filename: metadata.filename,
        },
        secondBookHeadId,
      ),
    ]);
    const conflictedReview = requireReview({
      journal: conflictedJournal,
      revision: 42,
    });
    expectRefused(
      planAnnotationResolution({
        journal: conflictedJournal,
        review: conflictedReview,
        bookId: BOOK,
        highlightId: HIGHLIGHT,
        revision: 42,
        operationId: uuid(507),
        value: fixture.liveA,
      }),
      'book-conflict',
    );

    const removedJournal = rawJournal([
      bookOperation(null),
      ...fixture.journal.operations.filter(operation => operation.kind !== 'book'),
    ]);
    const removedReview = requireReview({ journal: removedJournal, revision: 42 });
    expectRefused(
      planAnnotationResolution({
        journal: removedJournal,
        review: removedReview,
        bookId: BOOK,
        highlightId: HIGHLIGHT,
        revision: 42,
        operationId: uuid(508),
        value: fixture.liveA,
      }),
      'removed',
    );
  });

  it('rejects malformed confirmation structures as invalid-request', () => {
    const fixture = conflictFixture();
    expectContractFailure(
      () =>
        planAnnotationResolution({
          journal: fixture.journal,
          review: fixture.review,
          bookId: BOOK,
          highlightId: HIGHLIGHT,
          revision: 42,
          operationId: 'not-a-uuid',
          value: fixture.liveA,
        }),
      'invalid-request',
    );
    expectContractFailure(
      () =>
        planAnnotationResolution({
          journal: fixture.journal,
          review: fixture.review,
          bookId: BOOK,
          highlightId: HIGHLIGHT,
          revision: 42,
          operationId: uuid(509),
          value: { ...fixture.liveA, section: -1 },
        }),
      'invalid-request',
    );
  });

  it('accepts 128 reviewed heads and rejects 129 heads or over-limit append capacities as journal-limit', () => {
    expect(MAX_HEAD_SET).toBe(128);
    expect(MAX_JOURNAL_OPERATIONS).toBe(20000);
    expect(MAX_JOURNAL_BYTES).toBe(8 * 1024 * 1024);

    const valid = manyHeadJournal(MAX_HEAD_SET);
    const review = requireReview({
      journal: valid.journal,
      revision: 9,
    });
    expect(review.highlightHeads).toEqual(valid.headIds);
    expect(review.alternatives).toHaveLength(MAX_HEAD_SET);
    const selected = review.alternatives.find(alternative => alternative.value !== null);
    if (!selected || selected.value === null) throw new Error('expected live alternative');
    const accepted = planAnnotationResolution({
      journal: valid.journal,
      review,
      bookId: BOOK,
      highlightId: HIGHLIGHT,
      revision: 9,
      operationId: uuid(510),
      value: selected.value,
    });
    expect(accepted.kind).toBe('resolution');
    if (accepted.kind !== 'resolution') throw new Error('expected resolution plan');
    expect(accepted.operation.parents).toEqual(valid.headIds);
    expect(accepted.operation.parents).toHaveLength(MAX_HEAD_SET);

    const overMany = manyHeadJournal(MAX_HEAD_SET + 1);
    expectContractFailure(
      () =>
        planAnnotationReview({
          journal: overMany.journal,
          bookId: BOOK,
          highlightId: HIGHLIGHT,
          revision: 9,
          expected,
        }),
      'journal-limit',
    );
    const overReview = reviewForManyHeads(overMany.headIds, overMany.values, 9);
    const overResult = planAnnotationResolution({
      journal: overMany.journal,
      review: overReview,
      bookId: BOOK,
      highlightId: HIGHLIGHT,
      revision: 9,
      operationId: uuid(511),
      value: overMany.values.get(overMany.headIds[0] ?? uuid(1)) ?? highlight(),
    });
    expectRefused(overResult, 'journal-limit');

    const countFixture = hugeOperationCountJournal();
    const countReview: AnnotationReview = {
      bookId: BOOK,
      revision: 11,
      heads: [BOOK_HEAD_ID],
      expected,
      highlightId: HIGHLIGHT,
      highlightHeads: [countFixture.liveAId, countFixture.liveBId].sort(),
      alternatives: [
        {
          operationId: countFixture.liveAId,
          value: countFixture.liveA,
          provenance: { parents: [], declaredCreatedAt: countFixture.liveA.createdAt },
        },
        {
          operationId: countFixture.liveBId,
          value: countFixture.liveB,
          provenance: { parents: [], declaredCreatedAt: countFixture.liveB.createdAt },
        },
      ],
    };
    const originalOperations = countFixture.journal.operations;
    const countResult = planAnnotationResolution({
      journal: countFixture.journal,
      review: countReview,
      bookId: BOOK,
      highlightId: HIGHLIGHT,
      revision: 11,
      operationId: uuid(512),
      value: countFixture.liveA,
    });
    expectRefused(countResult, 'journal-limit');
    expect(countFixture.journal.operations).toBe(originalOperations);
    expect(countFixture.journal.operations).toHaveLength(MAX_JOURNAL_OPERATIONS);
    const extraOperation: Operation = {
      id: uuid(400000),
      parents: [],
      kind: 'progress',
      bookId: BOOK,
      deviceId: uuid(400001),
      value: { cfi: null, wordsPerMinute: 225, readAt: '2026-12-13T10:00:00Z' },
    };
    const overCountJournal = rawJournal([...originalOperations, extraOperation]);
    expectContractFailure(
      () =>
        planAnnotationReview({
          journal: overCountJournal,
          bookId: BOOK,
          highlightId: HIGHLIGHT,
          revision: 11,
          expected,
        }),
      'journal-limit',
    );

    const oversized = oversizedJournal();
    expect(() => encodeJournal(oversized.journal)).toThrow('Sync journal byte limit exceeded');
    const oversizedReview: AnnotationReview = {
      bookId: BOOK,
      revision: 12,
      heads: [BOOK_HEAD_ID],
      expected,
      highlightId: HIGHLIGHT,
      highlightHeads: [oversized.liveAId, oversized.liveBId].sort(),
      alternatives: [
        {
          operationId: oversized.liveAId,
          value: oversized.liveA,
          provenance: { parents: [], declaredCreatedAt: oversized.liveA.createdAt },
        },
        {
          operationId: oversized.liveBId,
          value: oversized.liveB,
          provenance: { parents: [], declaredCreatedAt: oversized.liveB.createdAt },
        },
      ],
    };
    const oversizedResult = planAnnotationResolution({
      journal: oversized.journal,
      review: oversizedReview,
      bookId: BOOK,
      highlightId: HIGHLIGHT,
      revision: 12,
      operationId: uuid(513),
      value: oversized.liveA,
    });
    expectRefused(oversizedResult, 'journal-limit');
    expect(oversized.journal.operations).toHaveLength(
      3 + Math.ceil(MAX_JOURNAL_BYTES / 400_000) + 2,
    );
    expectContractFailure(
      () =>
        planAnnotationReview({
          journal: oversized.journal,
          bookId: BOOK,
          highlightId: HIGHLIGHT,
          revision: 12,
          expected,
        }),
      'journal-limit',
    );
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
    const source = readFileSync(new URL('./annotation-review.ts', import.meta.url), 'utf8');
    const runtime = runtimeSpecifiers(source);
    expect(forbiddenRuntimeSpecifiers(source)).toEqual([]);
    expect([...runtime].sort()).toEqual(['./journal', './materialization-contract', './sync-strings']);
    expect(source).not.toMatch(/@tauri-apps|\bsvelte\b|\bsqlite\b|\bdocument\.|\bwindow\./i);
    expect(source).toMatch(/^\/\* SPDX-License-Identifier: MPL-2\.0 \*\/$/m);
  });

  it('proves the import detector catches a deliberately forbidden fixture', () => {
    const fixture = [
      "import { invoke } from '@tauri-apps/api/core';",
      "import { writable } from 'svelte/store';",
      "import Database from 'sqlite';",
      "import { provider } from './provider-sdk';",
      "import type { Highlight } from '../model';",
      "import { heads } from './journal';",
    ].join('\n');
    expect(forbiddenRuntimeSpecifiers(fixture)).toEqual([
      '@tauri-apps/api/core',
      'svelte/store',
      'sqlite',
      './provider-sdk',
    ]);
  });
});

describe('conflictedHighlights', () => {
  it('lists per book only the highlights with more than one current head', () => {
    const journal = rawJournal([
      bookOperation(),
      highlightOperation(uuid(1), highlight({ note: 'a' })),
      highlightOperation(uuid(2), null),
      highlightOperation(uuid(3), highlight({ id: OTHER_HIGHLIGHT }), [], OTHER_HIGHLIGHT),
    ]);
    expect(conflictedHighlights(journal)).toEqual({ [BOOK]: [HIGHLIGHT] });
  });

  it('stops listing a highlight once a single head remains', () => {
    const forked = [
      bookOperation(),
      highlightOperation(uuid(1), highlight({ note: 'a' })),
      highlightOperation(uuid(2), highlight({ note: 'b' })),
    ];
    expect(conflictedHighlights(rawJournal(forked))).toEqual({ [BOOK]: [HIGHLIGHT] });
    const resolved = [...forked, highlightOperation(uuid(3), highlight({ note: 'c' }), [uuid(1), uuid(2)])];
    expect(conflictedHighlights(rawJournal(resolved))).toEqual({});
  });
});
