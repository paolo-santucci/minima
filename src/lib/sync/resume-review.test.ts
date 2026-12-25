/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { emptyState, type BookMetadata, type Highlight, type ReadingState } from '../model';
import { heads, mergeJournals, type Journal, type Operation } from './journal';
import type {
  AdoptRequest,
  Expected,
  ResumeReview,
} from './materialization-contract';
import { CATALOG } from '../strings';
import {
  buildResumeReview,
  deviceLabels,
  isValidCfiSyntax,
  planResumeAdoption,
  positionText,
  type ResumeAdoptionInput,
  type ResumeAdoptionSnapshot,
  type ResumeReviewInput,
} from './resume-review';

const BOOK = 'a'.repeat(64);
const LEASE = '00000000-0000-4000-8000-000000000900';
const LOCAL_DEVICE = '00000000-0000-4000-8000-000000000100';
const DEVICE_A = '00000000-0000-4000-8000-000000000110';
const DEVICE_B = '00000000-0000-4000-8000-000000000120';
const DEVICE_C = '00000000-0000-4000-8000-000000000130';
const DEVICE_D = '00000000-0000-4000-8000-000000000140';

const uuid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');

const metadata: BookMetadata = {
  id: BOOK,
  title: 'Title',
  author: 'Author',
  filename: 'book.epub',
};

const highlight: Highlight = {
  id: uuid(500),
  cfi: 'epubcfi(/6/4!/4/2/2/1:1)',
  section: 1,
  chapter: 'Chapter One',
  offset: 4,
  text: 'Quoted text',
  note: 'My note',
  createdAt: '2026-01-01T00:00:00Z',
};

const localCfi = 'epubcfi(/6/4!/4/2/1:0)';
const remoteCfiA = 'epubcfi(/6/4!/4/2/1:5)';
const remoteCfiB = 'epubcfi(/6/4!/4/2/2:0)';

function state(overrides: Partial<ReadingState> = {}): ReadingState {
  return {
    id: BOOK,
    cfi: localCfi,
    highlights: [highlight],
    wordsPerMinute: 320,
    ...overrides,
  };
}

function expected(overrides: Partial<Expected> = {}): Expected {
  return {
    metadata,
    state: state(),
    content: { kind: 'present', generation: 2, byteLength: 2048 },
    removed: false,
    ...overrides,
  };
}

function bookOperation(id: string, parents: string[] = [], title = metadata.title): Operation {
  return {
    id,
    parents,
    kind: 'book',
    bookId: BOOK,
    value: { title, author: metadata.author, filename: metadata.filename },
  };
}

function progressOperation(
  id: string,
  deviceId: string,
  value: { cfi: string | null; wordsPerMinute: number; readAt: string } | null,
  parents: string[] = [],
): Operation {
  return { id, parents, kind: 'progress', bookId: BOOK, deviceId, value };
}

function journalOf(operations: Operation[]): Journal {
  return mergeJournals({ version: 2, operations });
}

/** Journal with a sole book head, two usable heads for A, one usable plus one
 *  null head for B, only unusable heads for C/D, and a local device head. */
function reviewJournal(options: { swapDeclarationTimes?: boolean } = {}): Journal {
  const timeA1 = options.swapDeclarationTimes ? '2026-12-03T10:00:00Z' : '2026-12-01T10:00:00Z';
  const timeA2 = options.swapDeclarationTimes ? '2026-12-01T10:00:00Z' : '2026-12-03T10:00:00Z';
  const aRoot = uuid(10);
  const a1 = uuid(11);
  const a2 = uuid(12);
  const bNull = uuid(20);
  const bUsable = uuid(21);
  const cTomb = uuid(30);
  const dMalformed = uuid(40);
  const localHead = uuid(50);
  return journalOf([
    bookOperation(uuid(1)),
    progressOperation(aRoot, DEVICE_A, { cfi: 'epubcfi(/6/4)', wordsPerMinute: 200, readAt: '2026-11-01T10:00:00Z' }),
    progressOperation(a1, DEVICE_A, { cfi: remoteCfiA, wordsPerMinute: 240, readAt: timeA1 }, [aRoot]),
    progressOperation(a2, DEVICE_A, { cfi: 'epubcfi(/6/4!/4/2/1:9)', wordsPerMinute: 260, readAt: timeA2 }, [aRoot]),
    progressOperation(bNull, DEVICE_B, { cfi: null, wordsPerMinute: 210, readAt: '2026-12-02T10:00:00Z' }),
    progressOperation(bUsable, DEVICE_B, { cfi: remoteCfiB, wordsPerMinute: 230, readAt: '2026-12-04T10:00:00Z' }),
    progressOperation(cTomb, DEVICE_C, null),
    progressOperation(dMalformed, DEVICE_D, { cfi: 'not-a-cfi', wordsPerMinute: 250, readAt: '2026-12-05T10:00:00Z' }),
    progressOperation(localHead, LOCAL_DEVICE, { cfi: localCfi, wordsPerMinute: 320, readAt: '2026-12-06T10:00:00Z' }),
  ]);
}

function reviewInput(overrides: Partial<ResumeReviewInput> = {}): ResumeReviewInput {
  return {
    bookId: BOOK,
    revision: 7,
    expected: expected(),
    localDeviceId: LOCAL_DEVICE,
    localCfi,
    journal: reviewJournal(),
    ...overrides,
  };
}

function reviewOf(journal: Journal = reviewJournal(), exp: Expected = expected()): ResumeReview {
  return buildResumeReview(reviewInput({ journal, expected: exp })).review;
}

function adoptionSnapshot(overrides: Partial<ResumeAdoptionSnapshot> = {}): ResumeAdoptionSnapshot {
  const journal = overrides.journal ?? reviewJournal();
  return {
    bookId: BOOK,
    revision: 7,
    journal,
    observed: {
      [BOOK + '/book']: uuid(1),
      [BOOK + '/progress/' + LOCAL_DEVICE]: uuid(50),
    },
    expected: expected(),
    leaseId: LEASE,
    pendingCapture: false,
    readerBusy: false,
    ...overrides,
  };
}

function selectionFrom(review: ResumeReview, operationId: string) {
  const candidate = review.candidates.find(item => item.operationId === operationId);
  if (!candidate) throw new Error('Missing test candidate');
  return {
    deviceId: candidate.deviceId,
    progressId: candidate.operationId,
    deviceHeads: [...candidate.deviceHeads],
    cfi: candidate.cfi,
  };
}

function adoptionInput(overrides: Partial<ResumeAdoptionInput> = {}): ResumeAdoptionInput {
  const journal = overrides.snapshot?.journal ?? reviewJournal();
  const exp = overrides.snapshot?.expected ?? expected();
  const review = overrides.review ?? reviewOf(journal, exp);
  const selection = overrides.selection ?? selectionFrom(review, uuid(11));
  const snapshot = overrides.snapshot ?? adoptionSnapshot({ journal, expected: exp });
  return { review, selection, snapshot };
}

describe('buildResumeReview', () => {
  it('retains every usable per-device head and complete head facts without ranking or preselection', () => {
    const result = buildResumeReview(reviewInput());
    const { review } = result;

    expect(review.bookId).toBe(BOOK);
    expect(review.revision).toBe(7);
    expect(review.heads).toEqual([uuid(1)]);
    expect(review.expected).toEqual(expected());
    expect(review.localDeviceId).toBe(LOCAL_DEVICE);
    expect(review.localCfi).toBe(localCfi);
    expect(result.keepLocal).toEqual({ deviceId: LOCAL_DEVICE, cfi: localCfi });
    // This device read last, so nothing is asked; the facts stay complete.
    expect(result.offer).toBe('none');

    const candidates = review.candidates;
    const aCandidates = candidates.filter(item => item.deviceId === DEVICE_A);
    expect(aCandidates.map(item => item.operationId)).toEqual([uuid(11), uuid(12)]);
    expect(aCandidates.every(item => item.cfi === remoteCfiA || item.cfi === 'epubcfi(/6/4!/4/2/1:9)')).toBe(true);
    expect(aCandidates.every(item => item.deviceHeads.length === 2)).toBe(true);
    expect(aCandidates.every(item => item.deviceHeads.includes(uuid(11)) && item.deviceHeads.includes(uuid(12)))).toBe(true);

    const bCandidates = candidates.filter(item => item.deviceId === DEVICE_B);
    expect(bCandidates.map(item => item.operationId)).toEqual([uuid(21)]);
    expect(bCandidates[0].deviceHeads).toEqual([uuid(20), uuid(21)]);
    expect(bCandidates[0].cfi).toBe(remoteCfiB);
    expect(bCandidates[0].declaredReadAt).toBe('2026-12-04T10:00:00Z');

    // Null, tombstoned and malformed CFI heads are excluded from candidates
    // without erasing the complete reviewed head facts.
    expect(candidates.some(item => item.operationId === uuid(20))).toBe(false);
    expect(candidates.some(item => item.operationId === uuid(30))).toBe(false);
    expect(candidates.some(item => item.operationId === uuid(40))).toBe(false);
    expect(candidates.some(item => item.deviceId === DEVICE_C)).toBe(false);
    expect(candidates.some(item => item.deviceId === DEVICE_D)).toBe(false);

    expect(result.deviceHeads).toEqual([
      { deviceId: DEVICE_A, heads: [uuid(11), uuid(12)] },
      { deviceId: DEVICE_B, heads: [uuid(20), uuid(21)] },
      { deviceId: DEVICE_C, heads: [uuid(30)] },
      { deviceId: DEVICE_D, heads: [uuid(40)] },
      { deviceId: LOCAL_DEVICE, heads: [uuid(50)] },
    ]);

    // No alternative is preselected and no rank/preference metadata exists.
    for (const candidate of candidates) {
      expect(Object.hasOwn(candidate, 'selected')).toBe(false);
      expect(Object.hasOwn(candidate, 'rank')).toBe(false);
    }
    expect(Object.hasOwn(result, 'selected')).toBe(false);
    expect(Object.hasOwn(result, 'request')).toBe(false);
    expect(Object.hasOwn(result, 'write')).toBe(false);
  });

  it('does not derive candidate order from declared read times', () => {
    const first = buildResumeReview(reviewInput({ journal: reviewJournal() }));
    const swapped = buildResumeReview(reviewInput({ journal: reviewJournal({ swapDeclarationTimes: true }) }));
    const order = (review: ResumeReview) =>
      review.candidates.map(item => `${item.deviceId}:${item.operationId}`);
    expect(order(first.review)).toEqual(order(swapped.review));
    expect(swapped.review.candidates.find(item => item.operationId === uuid(11))?.declaredReadAt)
      .toBe('2026-12-03T10:00:00Z');
  });

  it('does not require a remote-choice panel for zero or one usable position and keeps local choice write-free', () => {
    const journal = journalOf([
      bookOperation(uuid(1)),
      progressOperation(uuid(20), DEVICE_B, { cfi: remoteCfiB, wordsPerMinute: 230, readAt: '2026-12-04T10:00:00Z' }),
    ]);
    const one = buildResumeReview(reviewInput({ journal }));
    expect(one.review.candidates).toHaveLength(1);
    expect(one.offer).toBe('none');
    expect(one.keepLocal).toEqual({ deviceId: LOCAL_DEVICE, cfi: localCfi });
    expect(Object.hasOwn(one, 'request')).toBe(false);
    expect(Object.hasOwn(one, 'operations')).toBe(false);

    const none = buildResumeReview(
      reviewInput({
        journal: journalOf([
          bookOperation(uuid(1)),
          progressOperation(uuid(30), DEVICE_C, null),
        ]),
      }),
    );
    expect(none.review.candidates).toEqual([]);
    expect(none.offer).toBe('none');
    expect(none.keepLocal).toEqual({ deviceId: LOCAL_DEVICE, cfi: localCfi });
  });
});

describe('buildResumeReview range positions', () => {
  it('keeps a saved engine range CFI as a candidate', () => {
    const cfi = 'epubcfi(/6/4[chap^,01]!/4/2,/1:0,/1:5)';
    const result = buildResumeReview(reviewInput({
      journal: journalOf([
        progressOperation(uuid(31), DEVICE_A, { cfi, wordsPerMinute: 200, readAt: '2026-11-01T10:00:00Z' }),
      ]),
    }));
    expect(result.review.candidates.map(candidate => candidate.cfi)).toEqual([cfi]);
  });
});

describe('isValidCfiSyntax', () => {
  it.each([
    'epubcfi(/6/4)',
    'epubcfi(/6/4!/4/2/1:0)',
    'epubcfi(/6/4[chap01]!/4/2/1:0)',
    // Output of the pinned engine's fromRange/joinIndir: points, then parent,start,end ranges.
    'epubcfi(/6/4[chap^,01]!/4/2/1:3)',
    'epubcfi(/6/4[chap^,01]!/4/2,/1:0,/1:5)',
    'epubcfi(/6/4[chap^,01]!/4/4[p^,2^[x^]^(y^)^;^=^^],/1:0,/1:6)',
    'epubcfi(/6/4!/4,/2/1:2,/4[p^,2^[x^]^(y^)^;^=^^]/1:4)',
    // The engine leaves a side empty when that boundary is the parent itself.
    'epubcfi(/6/4!/4,,/2/1:5)',
    'epubcfi(/6/4!/4/4,,/1:3)',
    // Accepted by the native adoption check.
    'epubcfi(/6/4[chap^]01]!/4/2/1:12)',
    'epubcfi(/6/4!/4/2[a]:3)',
    'epubcfi(/6/4!/4/2/1:3[before;s=a])',
  ])('accepts %s', value => {
    expect(isValidCfiSyntax(value)).toBe(true);
  });

  it.each([
    '',
    'not-a-cfi',
    'epubcfi()',
    'epubcfi(/6/4',
    'epubcfi(/6/4) extra',
    'epubcfi(/6/4!/)',
    'epubcfi(/6/4!/4/2/1:)',
    'epubcfi(/6/4!/4/2/1:0,)',
    // The engine keeps the step on each side, never a bare offset.
    'epubcfi(/6/4!/4/2/1,:0,:10)',
    'epubcfi(/6/4!/4/2/1,,:10)',
    'epubcfi(/6/4[unclosed!/4/2)',
    'epubcfi(/6/4!/4/2/1:0,/6/4!/4/2/1:5)',
    'epubcfi(/6/4,/2)',
    'epubcfi(/6/4,,)',
    'epubcfi(,/2,/4)',
    'epubcfi(/6/4,/2,/4,/6)',
    'epubcfi(/6/4,/2,4)',
    'epubcfi(/6/4[a,b]!/4)',
    'epubcfi(/6/4[a(b)]!/4)',
    'epubcfi(/6/4^)',
    'epubcfi(/06/4)',
    'epubcfi(/0)',
    'epubcfi(/6/4!4)',
    'epubcfi(/6/4!/4/2/1:01)',
    'epubcfi(/6/4!/4/2/1:0/2)',
    'epubcfi(/6/99999999999999999999)',
  ])('rejects %s', value => {
    expect(isValidCfiSyntax(value)).toBe(false);
  });

  it('bounds the CFI by UTF-8 bytes, as the native check does', () => {
    expect(isValidCfiSyntax(`epubcfi(/6/4[${'a'.repeat(8192)}])`)).toBe(false);
    expect(isValidCfiSyntax(`epubcfi(/6/4[${'é'.repeat(4096)}])`)).toBe(false);
    expect(isValidCfiSyntax(`epubcfi(/6/4[${'é'.repeat(2048)}])`)).toBe(true);
  });
});

describe('planResumeAdoption', () => {
  it('copies only the exact selected CFI and stages ordinary later capture', () => {
    const input = adoptionInput();
    const beforeJournal = structuredClone(input.snapshot.journal);
    const beforeObserved = structuredClone(input.snapshot.observed);
    const beforeExpected = structuredClone(input.snapshot.expected);

    const result = planResumeAdoption(input);
    expect(result.kind).toBe('adopt');
    if (result.kind !== 'adopt') return;

    const expectedRequest: AdoptRequest = {
      bookId: BOOK,
      revision: 7,
      expected: expected(),
      leaseId: LEASE,
      deviceId: DEVICE_A,
      progressId: uuid(11),
      deviceHeads: [uuid(11), uuid(12)],
      cfi: remoteCfiA,
    };
    expect(result.request).toEqual(expectedRequest);
    expect(result.nextState).toEqual({ ...state(), cfi: remoteCfiA });
    expect(result.nextState.wordsPerMinute).toBe(320);
    expect(result.nextState.highlights).toEqual([highlight]);
    expect(result.nextRevision).toBe(8);
    expect(result.staging).toEqual({
      kind: 'ordinary-capture',
      immediateOperation: null,
      laterCaptureParent: uuid(50),
    });
    expect(result.staging.laterCaptureParent).not.toBe(uuid(11));

    // No immediate progress operation, observations or other-device heads changed.
    expect(Object.hasOwn(result, 'journal')).toBe(false);
    expect(Object.hasOwn(result, 'operations')).toBe(false);
    expect(Object.hasOwn(result, 'observed')).toBe(false);
    expect(input.snapshot.journal).toEqual(beforeJournal);
    expect(input.snapshot.observed).toEqual(beforeObserved);
    expect(input.snapshot.expected).toEqual(beforeExpected);
    const progressHeads = heads(mergeJournals(input.snapshot.journal)).get(
      `${BOOK}/progress/${DEVICE_B}`,
    );
    expect(progressHeads?.map(op => op.id).sort()).toEqual([uuid(20), uuid(21)].sort());
  });

  it('reports unchanged without staging when the stored CFI is already current', () => {
    const sameCfi = remoteCfiB;
    const current = expected({ state: state({ cfi: sameCfi }) });
    const journal = journalOf([
      bookOperation(uuid(1)),
      progressOperation(uuid(11), DEVICE_A, { cfi: remoteCfiA, wordsPerMinute: 240, readAt: '2026-12-01T10:00:00Z' }),
      progressOperation(uuid(50), LOCAL_DEVICE, { cfi: sameCfi, wordsPerMinute: 320, readAt: '2026-12-06T10:00:00Z' }),
    ]);
    const review = reviewOf(journal, current);
    const selection = selectionFrom(review, uuid(50));
    const result = planResumeAdoption(adoptionInput({
      review,
      selection,
      snapshot: adoptionSnapshot({ journal, expected: current }),
    }));
    expect(result).toEqual({ kind: 'outcome', outcome: { kind: 'unchanged', revision: 7 } });
    expect(Object.hasOwn(result, 'staging')).toBe(false);
  });

  it('allows the canonical 225 WPM default only for genuine absent state after migration', () => {
    const absentState = expected({ state: null });
    const input = adoptionInput({
      review: reviewOf(reviewJournal(), absentState),
      snapshot: adoptionSnapshot({ expected: absentState }),
    });
    const adopted = planResumeAdoption(input);
    expect(adopted.kind).toBe('adopt');
    if (adopted.kind !== 'adopt') return;
    expect(adopted.nextState).toEqual({ ...emptyState(BOOK), cfi: remoteCfiA });
    expect(adopted.nextState.wordsPerMinute).toBe(225);
    expect(adopted.nextState.highlights).toEqual([]);
  });

  it.each([
    {
      name: 'removed publication',
      mutate: (input: ResumeAdoptionInput) => {
        input.snapshot.expected.removed = true;
        return input;
      },
      outcome: { kind: 'refused', reason: 'removed' },
    },
    {
      name: 'conflicting book heads',
      mutate: (input: ResumeAdoptionInput) => {
        const extra = bookOperation(uuid(2), [], 'Other title');
        input.snapshot.journal = journalOf([...input.snapshot.journal.operations, extra]);
        input.review = reviewOf(input.snapshot.journal, input.snapshot.expected);
        input.selection = selectionFrom(input.review, uuid(11));
        return input;
      },
      outcome: { kind: 'refused', reason: 'book-conflict' },
    },
    {
      name: 'absent content',
      mutate: (input: ResumeAdoptionInput) => {
        input.snapshot.expected = expected({ content: { kind: 'absent', generation: 2 } });
        input.review = reviewOf(input.snapshot.journal, input.snapshot.expected);
        input.selection = selectionFrom(input.review, uuid(11));
        return input;
      },
      outcome: { kind: 'refused', reason: 'content-absent' },
    },
    {
      name: 'pending capture',
      mutate: (input: ResumeAdoptionInput) => {
        input.snapshot.pendingCapture = true;
        return input;
      },
      outcome: { kind: 'deferred', reason: 'pending-capture' },
    },
    {
      name: 'reader busy',
      mutate: (input: ResumeAdoptionInput) => {
        input.snapshot.readerBusy = true;
        return input;
      },
      outcome: { kind: 'deferred', reason: 'reader-busy' },
    },
    {
      name: 'stale revision',
      mutate: (input: ResumeAdoptionInput) => {
        input.snapshot.revision = 8;
        return input;
      },
      outcome: { kind: 'refused', reason: 'stale-review' },
    },
    {
      name: 'changed device head set',
      mutate: (input: ResumeAdoptionInput) => {
        const extraHead = progressOperation(
          uuid(13),
          DEVICE_A,
          { cfi: 'epubcfi(/6/4!/4/2/3:0)', wordsPerMinute: 250, readAt: '2026-12-07T10:00:00Z' },
          [uuid(10)],
        );
        input.snapshot.journal = journalOf([...input.snapshot.journal.operations, extraHead]);
        return input;
      },
      outcome: { kind: 'refused', reason: 'stale-review' },
    },
    {
      name: 'changed reviewed book head',
      mutate: (input: ResumeAdoptionInput) => {
        const oldHead = uuid(1);
        const nextHead = uuid(2);
        const replacement = journalOf([
          bookOperation(oldHead),
          bookOperation(nextHead, [oldHead]),
          ...input.snapshot.journal.operations.filter(op => op.kind !== 'book'),
        ]);
        input.snapshot.journal = replacement;
        return input;
      },
      outcome: { kind: 'refused', reason: 'stale-review' },
    },
    {
      name: 'changed expected local state',
      mutate: (input: ResumeAdoptionInput) => {
        input.snapshot.expected = expected({ state: state({ cfi: 'epubcfi(/6/4!/4/2/9:0)' }) });
        return input;
      },
      outcome: { kind: 'deferred', reason: 'local-divergence' },
    },
    {
      name: 'selected CFI does not match the stored operation',
      mutate: (input: ResumeAdoptionInput) => {
        input.selection = { ...input.selection, cfi: 'epubcfi(/6/4!/4/2/8:0)' };
        return input;
      },
      outcome: { kind: 'refused', reason: 'invalid-selection' },
    },
    {
      name: 'selected operation is not the current head',
      mutate: (input: ResumeAdoptionInput) => {
        input.selection = { ...input.selection, progressId: uuid(10) };
        return input;
      },
      outcome: { kind: 'refused', reason: 'invalid-selection' },
    },
    {
      name: 'selected operation is a tombstone',
      mutate: (input: ResumeAdoptionInput) => {
        input.selection = {
          deviceId: DEVICE_C,
          progressId: uuid(30),
          deviceHeads: [uuid(30)],
          cfi: 'epubcfi(/6/4!/4/2/5:0)',
        };
        return input;
      },
      outcome: { kind: 'refused', reason: 'invalid-selection' },
    },
    {
      name: 'forged partial device head set',
      mutate: (input: ResumeAdoptionInput) => {
        input.selection = { ...input.selection, deviceHeads: [uuid(11)] };
        return input;
      },
      outcome: { kind: 'refused', reason: 'stale-review' },
    },
  ])('refuses $name with a closed outcome and no write plan', ({ mutate, outcome }) => {
    const input = mutate(adoptionInput());
    const result = planResumeAdoption(input);
    expect(result).toEqual({ kind: 'outcome', outcome });
    expect(Object.hasOwn(result, 'request')).toBe(false);
    expect(Object.hasOwn(result, 'staging')).toBe(false);
    expect(Object.hasOwn(result, 'nextState')).toBe(false);
  });

  it('returns invalid-locator for malformed stored locator syntax', () => {
    const malformedJournal = journalOf([
      bookOperation(uuid(1)),
      progressOperation(uuid(40), DEVICE_D, { cfi: 'not-a-cfi', wordsPerMinute: 250, readAt: '2026-12-05T10:00:00Z' }),
    ]);
    const review = reviewOf(malformedJournal);
    const selection = {
      deviceId: DEVICE_D,
      progressId: uuid(40),
      deviceHeads: [uuid(40)],
      cfi: 'not-a-cfi',
    };
    const result = planResumeAdoption(adoptionInput({
      review,
      selection,
      snapshot: adoptionSnapshot({ journal: malformedJournal }),
    }));
    expect(result).toEqual({
      kind: 'outcome',
      outcome: { kind: 'refused', reason: 'invalid-locator' },
    });
  });

  it('refuses structurally valid over-limit and malformed selections with named outcomes', () => {
    const overLimit = Array.from({ length: 129 }, (_, index) => uuid(1000 + index));
    const tooMany = planResumeAdoption(adoptionInput({
      selection: { ...adoptionInput().selection, deviceHeads: overLimit },
    }));
    expect(tooMany).toEqual({
      kind: 'outcome',
      outcome: { kind: 'refused', reason: 'journal-limit' },
    });

    const duplicate = planResumeAdoption(adoptionInput({
      selection: { ...adoptionInput().selection, deviceHeads: [uuid(11), uuid(11)] },
    }));
    expect(duplicate).toEqual({
      kind: 'outcome',
      outcome: { kind: 'refused', reason: 'invalid-selection' },
    });
  });
});

describe('resume review module purity', () => {
  const PLATFORM_IMPORT = /from\s+['"][^'"]*(?:svelte|@tauri-apps|sqlite|indexeddb|provider|webdav|dropbox)[^'"]*['"]|\b(?:fetch|invoke)\s*\(/i;

  it('has no runtime Svelte, Tauri, SQLite or provider imports', () => {
    const source = readFileSync(new URL('./resume-review.ts', import.meta.url), 'utf8');
    expect(PLATFORM_IMPORT.test(source)).toBe(false);
    expect(/from\s+['"]\.\/materialization-contract['"]/.test(source)).toBe(true);

    // Prove the detector catches deliberate platform fixtures.
    expect(PLATFORM_IMPORT.test("import { invoke } from '@tauri-apps/api/core';")).toBe(true);
    expect(PLATFORM_IMPORT.test("import { onMount } from 'svelte';")).toBe(true);
    expect(PLATFORM_IMPORT.test("import type { SyncStorage } from './persistent';")).toBe(false);
    expect(PLATFORM_IMPORT.test('await fetch(url);')).toBe(true);
  });
});

describe('planResumeAdoption fraction', () => {
  function adoptedState(headFraction: number | null | undefined) {
    const journal = journalOf(reviewJournal().operations.map(operation =>
      operation.id === uuid(11) && operation.kind === 'progress' && operation.value
        ? { ...operation, value: { ...operation.value, fraction: headFraction } }
        : operation));
    const local = expected({ state: state({ fraction: 0.2 }) });
    const result = planResumeAdoption(adoptionInput({
      review: reviewOf(journal, local),
      snapshot: adoptionSnapshot({ journal, expected: local }),
    }));
    if (result.kind !== 'adopt') throw new Error('expected an adoption');
    return result.nextState;
  }

  it("takes the selected head's fraction", () => {
    expect(adoptedState(0.7)).toEqual({ ...state(), cfi: remoteCfiA, fraction: 0.7 });
  });

  it.each([null, undefined])('drops the local fraction when the head has %s', headFraction => {
    expect(adoptedState(headFraction)).toStrictEqual({ ...state(), cfi: remoteCfiA });
  });
});

describe('resume offer', () => {
  const read = '2026-12-04T10:00:00Z';
  const remote = (id: number, device: string, cfi = remoteCfiB, fraction?: number | null) =>
    progressOperation(uuid(id), device, { cfi, wordsPerMinute: 230, readAt: read, ...(fraction === undefined ? {} : { fraction }) } as { cfi: string; wordsPerMinute: number; readAt: string });
  const offerOf = (operations: Operation[], local: string | null, exp = expected({ state: local === null ? null : state({ cfi: local }) })) =>
    buildResumeReview(reviewInput({
      journal: journalOf([bookOperation(uuid(1)), ...operations]),
      localCfi: local,
      expected: exp,
    })).offer;

  it('is single-remote when the local CFI is null and one remote candidate exists', () => {
    expect(offerOf([remote(20, DEVICE_B)], null)).toBe('single-remote');
  });

  it('treats absent state and state with a null CFI alike', () => {
    expect(offerOf([remote(20, DEVICE_B)], null, expected({ state: null }))).toBe('single-remote');
    expect(offerOf([remote(20, DEVICE_B)], null, expected({ state: state({ cfi: null }) }))).toBe('single-remote');
  });

  it('is none when the sole candidate is this device', () => {
    expect(offerOf([remote(50, LOCAL_DEVICE, localCfi)], null)).toBe('none');
  });

  it('is none when the local CFI is set, even with one remote candidate', () => {
    expect(offerOf([remote(20, DEVICE_B)], localCfi)).toBe('none');
  });

  it('is multiple for several usable candidates whatever the local CFI', () => {
    const two = [remote(20, DEVICE_B), remote(21, DEVICE_C, remoteCfiA)];
    expect(offerOf(two, null)).toBe('multiple');
    expect(offerOf(two, localCfi)).toBe('multiple');
  });

  describe('when this device has a position of its own', () => {
    const at = (id: number, device: string, cfi: string, readAt: string) =>
      progressOperation(uuid(id), device, { cfi, wordsPerMinute: 230, readAt });
    const here = at(50, LOCAL_DEVICE, localCfi, '2026-12-04T12:00:00Z');
    const offer = (operations: Operation[], answered: string[] = []) => buildResumeReview(reviewInput({
      journal: journalOf([bookOperation(uuid(1)), ...operations]), localCfi, answered: new Set(answered),
    })).offer;

    it('is none when this device read last', () => {
      expect(offer([here, at(20, DEVICE_B, remoteCfiB, '2026-12-04T11:59:59Z')])).toBe('none');
      expect(offer([here, at(20, DEVICE_B, remoteCfiB, '2026-12-01T10:00:00Z'), at(21, DEVICE_C, remoteCfiA, '2026-12-02T10:00:00Z')])).toBe('none');
    });

    it('is multiple when another device read later or at the same time', () => {
      expect(offer([here, at(20, DEVICE_B, remoteCfiB, '2026-12-04T12:00:01Z')])).toBe('multiple');
      expect(offer([here, at(20, DEVICE_B, remoteCfiB, '2026-12-04T12:00:00Z')])).toBe('multiple');
    });

    it('is none for a later position that was answered, until that device reads on', () => {
      expect(offer([here, at(20, DEVICE_B, remoteCfiB, '2026-12-05T10:00:00Z')], [uuid(20)])).toBe('none');
      expect(offer([here, at(22, DEVICE_B, remoteCfiA, '2026-12-05T11:00:00Z')], [uuid(20)])).toBe('multiple');
    });

    it('is none when the other device is at the same place', () => {
      expect(offer([here, at(20, DEVICE_B, localCfi, '2026-12-05T10:00:00Z')])).toBe('none');
    });
  });

  it('is none for zero usable or only malformed candidates', () => {
    expect(offerOf([], null)).toBe('none');
    expect(offerOf([progressOperation(uuid(30), DEVICE_C, null)], null)).toBe('none');
    expect(offerOf([remote(40, DEVICE_D, 'not-a-cfi')], null)).toBe('none');
  });

  it('carries the progress head fraction, null when absent', () => {
    const review = buildResumeReview(reviewInput({
      journal: journalOf([
        bookOperation(uuid(1)),
        remote(20, DEVICE_B, remoteCfiB, 0.42),
        remote(21, DEVICE_C, remoteCfiA),
      ]),
    })).review;
    const byDevice = (id: string) => review.candidates.find(item => item.deviceId === id)?.fraction;
    expect(byDevice(DEVICE_B)).toBe(0.42);
    expect(byDevice(DEVICE_C)).toBeNull();
  });

  it('keeps keepLocal as the device and CFI pair', () => {
    expect(buildResumeReview(reviewInput()).keepLocal).toEqual({ deviceId: LOCAL_DEVICE, cfi: localCfi });
  });
});

describe('positionText', () => {
  it('rounds a fraction to a whole percent and falls back for null', () => {
    expect(positionText(0.42, CATALOG.en)).toBe('42% through the book');
    expect(positionText(0.005, CATALOG.en)).toBe('1% through the book');
    expect(positionText(null, CATALOG.en)).toBe('Position saved');
    expect(positionText(0.42, CATALOG.it)).toBe('42% del libro');
  });
});

describe('deviceLabels', () => {
  const candidate = (deviceId: string) => ({
    deviceId, operationId: uuid(900), deviceHeads: [], cfi: remoteCfiA, declaredReadAt: '', fraction: null,
  });
  const labelsFor = (ids: string[], local = LOCAL_DEVICE) =>
    deviceLabels({ ...reviewOf(), localDeviceId: local, candidates: ids.map(candidate) }, CATALOG.en);

  it('never numbers a sole remote device', () => {
    expect(labelsFor([DEVICE_A])).toEqual({ [DEVICE_A]: 'Another device' });
  });

  it('labels this device and numbers several remote devices consistently', () => {
    const labels = labelsFor([DEVICE_A, LOCAL_DEVICE, DEVICE_B, DEVICE_A]);
    expect(labels).toEqual({
      [DEVICE_A]: 'Device 1',
      [LOCAL_DEVICE]: 'This device',
      [DEVICE_B]: 'Device 2',
    });
  });
});

describe('resume review reads nothing', () => {
  it('has no body, provider or I/O surface and no auto-adopt path', () => {
    const source = readFileSync(new URL('./resume-review.ts', import.meta.url), 'utf8');
    expect(/\b(?:await|fetch|invoke|readFile)\b/.test(source)).toBe(false);
    expect(/requiresChoice/.test(source)).toBe(false);
  });
});
