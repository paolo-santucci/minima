/* SPDX-License-Identifier: MPL-2.0 */
import type { Highlight } from '../model';
import { encodeJournal, heads, mergeJournals, type Journal, type Operation } from './journal';
import {
  ContractError,
  MAX_HEAD_SET,
  MAX_JOURNAL_OPERATIONS,
  MAX_SAFE_REVISION,
  sameHighlight,
  type AnnotationReview,
  type Expected,
  type RefusedReason,
} from './materialization-contract';

/** Review input assembled from one canonical journal snapshot. */
export interface AnnotationReviewInput {
  journal: Journal;
  bookId: string;
  highlightId: string;
  revision: number;
  expected: Expected;
}

/** Confirmation input bound to the displayed review and a fresh operation id. */
export interface AnnotationResolutionInput {
  journal: Journal;
  review: AnnotationReview;
  bookId: string;
  highlightId: string;
  revision: number;
  operationId: string;
  value: Highlight | null;
}

/** A highlight journal operation created by an exact-head resolution. */
export type HighlightOperation = Extract<Operation, { kind: 'highlight' }>;

/** One resolution operation whose parents are exactly the reviewed heads. */
export interface AnnotationResolutionPlan {
  kind: 'resolution';
  bookId: string;
  highlightId: string;
  revision: number;
  bookHeads: string[];
  reviewedHeads: string[];
  operation: HighlightOperation;
}

/** Closed refusal result for an invalid or stale resolution confirmation. */
export interface AnnotationResolutionRefusal {
  kind: 'refused';
  reason: RefusedReason;
}

/** Result of planning one exact-head annotation resolution. */
export type AnnotationResolutionResult =
  | AnnotationResolutionPlan
  | AnnotationResolutionRefusal;

/**
 * Label for provenance facts. Operation ids, declared creation times and causal
 * parents are declared metadata only; they never order, rank or select an
 * alternative.
 */
export const ANNOTATION_PROVENANCE_LABEL =
  'Declared metadata: operation ID, declared creation time and causal parents; never orders, ranks or selects an alternative.';

const FINGERPRINT = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const BYTE_LIMIT_MESSAGE = 'Sync journal byte limit exceeded';

function rejectRequest(): never {
  throw new ContractError('invalid-request');
}

function rejectJournalLimit(): never {
  throw new ContractError('journal-limit');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isRevision(value: unknown): value is number {
  return isNonNegativeInteger(value) && value <= MAX_SAFE_REVISION;
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function isFingerprint(value: unknown): value is string {
  return typeof value === 'string' && FINGERPRINT.test(value);
}

function assertUuid(value: unknown): asserts value is string {
  if (!isUuid(value)) rejectRequest();
}

function assertFingerprint(value: unknown): asserts value is string {
  if (!isFingerprint(value)) rejectRequest();
}

function assertHighlightShape(value: unknown): asserts value is Highlight {
  if (!isRecord(value)) rejectRequest();
  if (!isUuid(value.id)) rejectRequest();
  if (!isText(value.cfi, 8192)) rejectRequest();
  if (!isNonNegativeInteger(value.section)) rejectRequest();
  if (!isText(value.chapter, 4096)) rejectRequest();
  if (!isNonNegativeInteger(value.offset)) rejectRequest();
  if (!isText(value.text, 200000)) rejectRequest();
  if (!isText(value.note, 200000)) rejectRequest();
  if (!isText(value.createdAt, 64)) rejectRequest();
}

function assertExpected(value: unknown, bookId: string): asserts value is Expected {
  if (!isRecord(value) || typeof value.removed !== 'boolean') rejectRequest();
  const metadataValue = value.metadata;
  if (metadataValue !== null) {
    if (!isRecord(metadataValue) || metadataValue.id !== bookId) rejectRequest();
  }
  const stateValue = value.state;
  if (stateValue !== null) {
    if (!isRecord(stateValue) || stateValue.id !== bookId) rejectRequest();
  }
  const contentValue = value.content;
  if (contentValue !== null) {
    if (!isRecord(contentValue)) rejectRequest();
    if (contentValue.kind !== 'present' && contentValue.kind !== 'absent') rejectRequest();
    if (!isRevision(contentValue.generation)) rejectRequest();
    if (
      contentValue.kind === 'present' &&
      (!isNonNegativeInteger(contentValue.byteLength) || contentValue.byteLength <= 0)
    ) {
      rejectRequest();
    }
  }
}

function assertHeadArray(value: unknown): asserts value is string[] {
  if (!Array.isArray(value)) rejectRequest();
  for (const head of value) {
    if (!isUuid(head)) rejectRequest();
  }
}

function assertAlternativeShape(value: unknown): void {
  if (!isRecord(value)) rejectRequest();
  if (!isUuid(value.operationId)) rejectRequest();
  if (value.value !== null) assertHighlightShape(value.value);
  const provenance = value.provenance;
  if (!isRecord(provenance)) rejectRequest();
  assertHeadArray(provenance.parents);
  const declaredCreatedAt = provenance.declaredCreatedAt;
  if (declaredCreatedAt !== null) {
    if (
      typeof declaredCreatedAt !== 'string' ||
      declaredCreatedAt.length > 64 ||
      !Number.isFinite(Date.parse(declaredCreatedAt))
    ) {
      rejectRequest();
    }
  }
}

function assertReviewShape(value: unknown): asserts value is AnnotationReview {
  if (!isRecord(value)) rejectRequest();
  const bookId = value.bookId;
  assertFingerprint(bookId);
  if (!isRevision(value.revision)) rejectRequest();
  assertUuid(value.highlightId);
  assertExpected(value.expected, bookId);
  assertHeadArray(value.heads);
  assertHeadArray(value.highlightHeads);
  if (!Array.isArray(value.alternatives)) rejectRequest();
  for (const alternative of value.alternatives) {
    assertAlternativeShape(alternative);
  }
}

function assertJournalShape(journal: unknown): asserts journal is Journal {
  if (!isRecord(journal) || journal.version !== 1 || !Array.isArray(journal.operations)) {
    rejectRequest();
  }
}

function mergeValidatedJournal(journal: Journal): Journal {
  try {
    return mergeJournals(journal);
  } catch {
    return rejectRequest();
  }
}

/** `encodeJournal` measures canonical UTF-8 bytes and rejects over-limit input. */
function exceedsJournalBytes(journal: Journal): boolean {
  try {
    encodeJournal(journal);
    return false;
  } catch (error) {
    if (error instanceof Error && error.message === BYTE_LIMIT_MESSAGE) return true;
    return rejectRequest();
  }
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortedIds(ids: readonly string[]): string[] {
  return [...ids].sort(compareIds);
}

function hasDuplicates(ids: readonly string[]): boolean {
  return new Set(ids).size !== ids.length;
}

function reviewHasDuplicateIds(review: AnnotationReview): boolean {
  if (hasDuplicates(review.heads) || hasDuplicates(review.highlightHeads)) return true;
  if (hasDuplicates(review.alternatives.map(alternative => alternative.operationId))) {
    return true;
  }
  return review.alternatives.some(alternative =>
    hasDuplicates(alternative.provenance.parents),
  );
}

function sameIdSet(left: readonly string[], right: readonly string[]): boolean {
  const sortedLeft = sortedIds(left);
  const sortedRight = sortedIds(right);
  return (
    sortedLeft.length === sortedRight.length &&
    sortedLeft.every((id, index) => id === sortedRight[index])
  );
}

function copyHighlight(value: Highlight): Highlight {
  return {
    id: value.id,
    cfi: value.cfi,
    section: value.section,
    chapter: value.chapter,
    offset: value.offset,
    text: value.text,
    note: value.note,
    createdAt: value.createdAt,
  };
}

function refusal(reason: RefusedReason): AnnotationResolutionRefusal {
  return { kind: 'refused', reason };
}

/** Highlight identities with concurrent current heads, keyed by publication.
 * Listing only: each review is planned and validated on its own. */
export function conflictedHighlights(journal: Journal): Record<string, string[]> {
  const listed: Record<string, string[]> = {};
  for (const [key, operations] of heads(journal)) {
    const [bookId, kind, highlightId] = key.split('/');
    if (kind === 'highlight' && operations.length > 1) (listed[bookId] ??= []).push(highlightId);
  }
  return listed;
}

/**
 * Builds the complete review for one conflicted highlight from a canonical
 * journal snapshot. Returns null when there is no concurrent head to review or
 * when the publication is removed, so note/anchor/quote text is never exposed.
 * Structurally valid over-limit heads or journals refuse as `journal-limit`.
 */
export function planAnnotationReview(
  input: AnnotationReviewInput,
): AnnotationReview | null {
  if (!isRecord(input)) rejectRequest();
  assertFingerprint(input.bookId);
  assertUuid(input.highlightId);
  if (!isRevision(input.revision)) rejectRequest();
  assertExpected(input.expected, input.bookId);
  assertJournalShape(input.journal);
  if (input.journal.operations.length > MAX_JOURNAL_OPERATIONS) rejectJournalLimit();
  const validated = mergeValidatedJournal(input.journal);
  if (input.expected.removed) return null;
  if (exceedsJournalBytes(validated)) rejectJournalLimit();

  const headMap = heads(validated);
  const bookHeads = (headMap.get(`${input.bookId}/book`) ?? [])
    .filter(operation => operation.kind === 'book')
    .map(operation => operation.id)
    .sort(compareIds);
  if (bookHeads.length > MAX_HEAD_SET) rejectJournalLimit();

  const highlightOperations = (headMap.get(`${input.bookId}/highlight/${input.highlightId}`) ?? [])
    .filter((operation): operation is HighlightOperation => operation.kind === 'highlight')
    .sort((left, right) => compareIds(left.id, right.id));
  if (highlightOperations.length > MAX_HEAD_SET) rejectJournalLimit();
  if (highlightOperations.length < 2) return null;

  return {
    bookId: input.bookId,
    revision: input.revision,
    heads: bookHeads,
    expected: input.expected,
    highlightId: input.highlightId,
    highlightHeads: highlightOperations.map(operation => operation.id),
    alternatives: highlightOperations.map(operation => ({
      operationId: operation.id,
      value: operation.value === null ? null : copyHighlight(operation.value),
      provenance: {
        parents: sortedIds(operation.parents),
        declaredCreatedAt:
          operation.value === null ? null : operation.value.createdAt,
      },
    })),
  };
}

function assertResolutionInput(input: AnnotationResolutionInput): void {
  if (!isRecord(input)) rejectRequest();
  assertFingerprint(input.bookId);
  assertUuid(input.highlightId);
  assertUuid(input.operationId);
  if (!isRevision(input.revision)) rejectRequest();
  if (input.value !== null) assertHighlightShape(input.value);
  assertReviewShape(input.review);
  assertJournalShape(input.journal);
}

function validateReviewedAlternatives(
  review: AnnotationReview,
  operations: ReadonlyMap<string, HighlightOperation>,
): boolean {
  if (review.alternatives.length !== operations.size) return false;
  for (const alternative of review.alternatives) {
    const operation = operations.get(alternative.operationId);
    if (!operation) return false;
    if (operation.value === null) {
      if (alternative.value !== null) return false;
    } else if (
      alternative.value === null ||
      !sameHighlight(operation.value, alternative.value)
    ) {
      return false;
    }
    if (!sameIdSet(operation.parents, alternative.provenance.parents)) return false;
    const expectedCreatedAt =
      operation.value === null ? null : operation.value.createdAt;
    if (alternative.provenance.declaredCreatedAt !== expectedCreatedAt) return false;
  }
  return true;
}

/**
 * Plans one exact-head annotation resolution against a fresh canonical journal
 * snapshot. Only a displayed live alternative value (semantic equality across
 * every Highlight field) or explicit deletion is accepted, with parents equal
 * to the complete reviewed conflict head set (2–128). The planner never writes
 * or retries; callers re-run a fresh review after any refusal.
 */
export function planAnnotationResolution(
  input: AnnotationResolutionInput,
): AnnotationResolutionResult {
  assertResolutionInput(input);
  if (input.journal.operations.length > MAX_JOURNAL_OPERATIONS) {
    return refusal('journal-limit');
  }
  const validated = mergeValidatedJournal(input.journal);
  if (reviewHasDuplicateIds(input.review)) return refusal('stale-review');

  const headMap = heads(validated);
  const rawBookHeads = headMap.get(`${input.bookId}/book`) ?? [];
  const rawHighlightHeads =
    headMap.get(`${input.bookId}/highlight/${input.highlightId}`) ?? [];
  if (
    input.review.heads.length > MAX_HEAD_SET ||
    input.review.highlightHeads.length > MAX_HEAD_SET ||
    rawBookHeads.length > MAX_HEAD_SET ||
    rawHighlightHeads.length > MAX_HEAD_SET
  ) {
    return refusal('journal-limit');
  }

  if (input.revision !== input.review.revision) return refusal('stale-review');
  if (
    input.review.bookId !== input.bookId ||
    input.review.highlightId !== input.highlightId
  ) {
    return refusal('invalid-selection');
  }

  const bookOperations = rawBookHeads.filter(
    (operation): operation is Extract<Operation, { kind: 'book' }> =>
      operation.kind === 'book',
  );
  if (!sameIdSet(bookOperations.map(operation => operation.id), input.review.heads)) {
    return refusal('stale-review');
  }
  if (input.review.expected.removed) return refusal('removed');
  if (bookOperations.length > 1) return refusal('book-conflict');
  if (bookOperations.length !== 1) return refusal('stale-review');
  if (bookOperations[0]?.value === null) return refusal('removed');

  const highlightOperations = rawHighlightHeads
    .filter((operation): operation is HighlightOperation => operation.kind === 'highlight')
    .sort((left, right) => compareIds(left.id, right.id));
  if (
    !sameIdSet(
      highlightOperations.map(operation => operation.id),
      input.review.highlightHeads,
    )
  ) {
    return refusal('stale-review');
  }
  if (highlightOperations.length < 2) return refusal('stale-review');

  const operationsByHead = new Map(
    highlightOperations.map(operation => [operation.id, operation]),
  );
  if (!validateReviewedAlternatives(input.review, operationsByHead)) {
    return refusal('stale-review');
  }

  let selectedValue: Highlight | null = null;
  if (input.value !== null) {
    const matching = input.review.alternatives.find(
      alternative =>
        alternative.value !== null &&
        sameHighlight(alternative.value, input.value),
    );
    if (!matching || matching.value === null) return refusal('invalid-selection');
    const operation = operationsByHead.get(matching.operationId);
    if (!operation || operation.value === null) return refusal('invalid-selection');
    selectedValue = copyHighlight(operation.value);
  }

  if (validated.operations.some(operation => operation.id === input.operationId)) {
    return refusal('invalid-selection');
  }

  const reviewedHeads = highlightOperations.map(operation => operation.id);
  const operation: HighlightOperation = {
    id: input.operationId,
    parents: reviewedHeads,
    kind: 'highlight',
    bookId: input.bookId,
    highlightId: input.highlightId,
    value: selectedValue,
  };

  if (validated.operations.length + 1 > MAX_JOURNAL_OPERATIONS) {
    return refusal('journal-limit');
  }
  const candidate: Journal = {
    version: 1,
    operations: [...validated.operations, operation],
  };
  if (exceedsJournalBytes(candidate)) return refusal('journal-limit');

  return {
    kind: 'resolution',
    bookId: input.bookId,
    highlightId: input.highlightId,
    revision: input.revision,
    bookHeads: bookOperations.map(bookOperation => bookOperation.id).sort(compareIds),
    reviewedHeads,
    operation,
  };
}
