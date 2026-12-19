/* SPDX-License-Identifier: MPL-2.0 */
import type { BookMetadata, ReadingState } from '../model';
import { bookMetadataOf, heads, mergeJournals, type Journal } from './journal';
import {
  sameBookMetadata,
  type EntityResult,
  type Expected,
  type Outcome,
  type PublicationResult,
} from './materialization-contract';
import {
  planHighlightProjection,
  type BlockingOutcome,
  type PlannedHighlightChange,
} from './materialization';

export type BookProjection =
  | { kind: 'unchanged' }
  | { kind: 'deferred'; reason: 'conflict' | 'tombstone' | 'local-divergence' | 'previously-observed-absence' }
  | { kind: 'download' | 'update'; book: BookMetadata; observedOperation: string };

/** Native projection body for one combined publication commit. */
export type PublicationProjectionBody =
  | {
      kind: 'live';
      bookHeadId: string;
      highlightHeads: { highlightId: string; operationId: string }[];
      nextMetadata: BookMetadata;
      nextState: ReadingState | null;
    }
  | { kind: 'tombstone'; bookHeadId: string };

/** Inputs to one combined metadata and annotation projection plan. */
export interface PublicationProjectionInput {
  journal: Journal;
  bookId: string;
  /** Reviewed journal revision; applied plans advance it once. */
  revision: number;
  /** Current guarded local rows; `state` is the local reading snapshot. */
  expected: Expected;
  observed: Readonly<Record<string, string>>;
  /** Optional intended highlight heads; must cover every changed/unobserved head. */
  highlightHeads?: readonly { highlightId: string; operationId: string }[];
}

/** One all-or-nothing publication plan with no partial observation advance. */
export interface PublicationProjectionPlan {
  bookId: string;
  /** Planned publication and per-entity outcomes using the reviewed revision. */
  result: PublicationResult;
  /** Commit body when the plan applies; null for unchanged or blocked plans. */
  projection: PublicationProjectionBody | null;
  nextMetadata: BookMetadata | null;
  nextState: ReadingState | null;
  removed: boolean;
  /** Intended highlight changes; always empty for blocked, unchanged or tombstone plans. */
  highlightChanges: PlannedHighlightChange[];
  /** Observed versions to advance atomically; always empty unless applied. */
  observedUpdates: Record<string, string>;
}

/** Plan a selected book without fetching bytes or modifying the catalog.
 * Missing previously observed books may have been deliberately evicted; do not
 * implicitly restore them. Tombstones never authorize physical deletion here.
 * Apply a plan only with an atomic journal revision, outbox and catalog guard.
 */
export function projectBook(journal: Journal, bookId: string, local: BookMetadata | null,
  observed: Readonly<Record<string, string>>): BookProjection {
  if (!/^[a-f0-9]{64}$/.test(bookId) || (local !== null && local.id !== bookId)) {
    throw new Error('Invalid publication identity');
  }
  const validated = mergeJournals(journal);
  const key = bookId + '/book';
  const candidates = heads(validated).get(key);
  if (!candidates) return {kind:'unchanged'};
  if (candidates.length !== 1) return {kind:'deferred',reason:'conflict'};
  const next = candidates[0];
  if (next.kind !== 'book') throw new Error('Invalid book head');
  if (next.value === null) return {kind:'deferred',reason:'tombstone'};

  const previousId = observed[key];
  const previous = previousId === undefined ? undefined : validated.operations.find(op => op.id === previousId);
  if (previousId !== undefined && (!previous || previous.kind !== 'book' || previous.bookId !== bookId)) {
    throw new Error('Invalid observed book version');
  }
  if (local === null) {
    if (previousId !== undefined) return {kind:'deferred',reason:'previously-observed-absence'};
    return {kind:'download',book:bookMetadataOf(bookId,next.value),observedOperation:next.id};
  }
  // Existing metadata may contain a local edit not yet represented in the journal.
  if (!previous || previous.kind !== 'book' || previous.value === null ||
      !sameBookMetadata(local,bookMetadataOf(bookId,previous.value))) {
    return {kind:'deferred',reason:'local-divergence'};
  }
  if (previousId === next.id) return {kind:'unchanged'};
  return {kind:'update',book:bookMetadataOf(bookId,next.value),observedOperation:next.id};
}

function publicationEntityKeys(journal: Journal, bookId: string): string[] {
  const keys = new Set<string>([bookId + '/book']);
  for (const operation of journal.operations) {
    if (operation.kind === 'highlight' && operation.bookId === bookId) {
      keys.add(bookId + '/highlight/' + operation.highlightId);
    }
  }
  return [...keys].sort((left, right) => left.localeCompare(right));
}

function blockedPublicationPlan(
  bookId: string,
  expected: Expected,
  outcome: BlockingOutcome,
  entityKeys: readonly string[],
): PublicationProjectionPlan {
  return {
    bookId,
    result: {
      bookId,
      outcome,
      entities: entityKeys.map(entityKey => ({ entityKey, outcome })),
    },
    projection: null,
    nextMetadata: expected.metadata,
    nextState: expected.state,
    removed: expected.removed,
    highlightChanges: [],
    observedUpdates: {},
  };
}

/** Plan one publication's metadata and every annotation as a single unit.
 * A live plan preserves local CFI, pace and unrelated highlights and never
 * materializes remote progress. Any ambiguous, divergent, mismatched or
 * omitted changed highlight blocks the whole publication without advancing an
 * observation. A sole book tombstone retains metadata, bytes and reading state;
 * competing heads refuse with `book-conflict` and a later live head can never
 * restore an already removed identity. Apply the plan only behind an atomic
 * native revision, outbox, row and causal guard.
 */
export function planPublicationProjection(
  input: PublicationProjectionInput,
): PublicationProjectionPlan {
  const { journal, bookId, revision, expected, observed } = input;
  if (
    !/^[a-f0-9]{64}$/.test(bookId) ||
    (expected.metadata !== null && expected.metadata.id !== bookId) ||
    (expected.state !== null && expected.state.id !== bookId)
  ) {
    throw new Error('Invalid publication identity');
  }
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new Error('Invalid publication revision');
  }
  const validated = mergeJournals(journal);
  const versions = heads(validated);
  const byId = new Map(validated.operations.map(operation => [operation.id, operation]));
  const bookKey = bookId + '/book';
  const entityKeys = publicationEntityKeys(validated, bookId);
  const bookCandidates = versions.get(bookKey);

  if (!bookCandidates) {
    const hasHighlights = entityKeys.some(key => key.startsWith(bookId + '/highlight/'));
    if (hasHighlights) {
      return blockedPublicationPlan(
        bookId,
        expected,
        { kind: 'deferred', reason: 'local-divergence' },
        entityKeys,
      );
    }
    const outcome: Outcome = { kind: 'unchanged', revision };
    return {
      bookId,
      result: { bookId, outcome, entities: [] },
      projection: null,
      nextMetadata: expected.metadata,
      nextState: expected.state,
      removed: expected.removed,
      highlightChanges: [],
      observedUpdates: {},
    };
  }

  if (bookCandidates.length !== 1) {
    return blockedPublicationPlan(
      bookId,
      expected,
      { kind: 'refused', reason: 'book-conflict' },
      entityKeys,
    );
  }
  const head = bookCandidates[0];
  if (!head || head.kind !== 'book') throw new Error('Invalid book head');
  const bookPreviousId = observed[bookKey];

  if (head.value === null) {
    if (bookPreviousId !== undefined) {
      const previous = byId.get(bookPreviousId);
      if (!previous || previous.kind !== 'book' || previous.bookId !== bookId) {
        return blockedPublicationPlan(
          bookId,
          expected,
          { kind: 'deferred', reason: 'local-divergence' },
          entityKeys,
        );
      }
      if (expected.removed && previous.value !== null) {
        return blockedPublicationPlan(
          bookId,
          expected,
          { kind: 'deferred', reason: 'local-divergence' },
          entityKeys,
        );
      }
      if (previous.value !== null) {
        const previousMetadata = bookMetadataOf(bookId, previous.value);
        if (expected.metadata === null || !sameBookMetadata(expected.metadata, previousMetadata)) {
          return blockedPublicationPlan(
            bookId,
            expected,
            { kind: 'deferred', reason: 'local-divergence' },
            entityKeys,
          );
        }
      }
    } else if (expected.metadata !== null) {
      return blockedPublicationPlan(
        bookId,
        expected,
        { kind: 'deferred', reason: 'local-divergence' },
        entityKeys,
      );
    }

    if (expected.removed && bookPreviousId === head.id) {
      const outcome: Outcome = { kind: 'unchanged', revision };
      return {
        bookId,
        result: {
          bookId,
          outcome,
          entities: [{ entityKey: bookKey, outcome }],
        },
        projection: null,
        nextMetadata: expected.metadata,
        nextState: expected.state,
        removed: true,
        highlightChanges: [],
        observedUpdates: {},
      };
    }
    const outcome: Outcome = { kind: 'applied', revision: revision + 1 };
    return {
      bookId,
      result: {
        bookId,
        outcome,
        entities: [{ entityKey: bookKey, outcome }],
      },
      projection: { kind: 'tombstone', bookHeadId: head.id },
      nextMetadata: expected.metadata,
      nextState: expected.state,
      removed: true,
      highlightChanges: [],
      observedUpdates: { [bookKey]: head.id },
    };
  }

  if (expected.removed) {
    return blockedPublicationPlan(
      bookId,
      expected,
      { kind: 'refused', reason: 'removed' },
      entityKeys,
    );
  }

  let bookChanged: boolean;
  if (bookPreviousId !== undefined) {
    const previous = byId.get(bookPreviousId);
    if (!previous || previous.kind !== 'book' || previous.bookId !== bookId) {
      return blockedPublicationPlan(
        bookId,
        expected,
        { kind: 'deferred', reason: 'local-divergence' },
        entityKeys,
      );
    }
    if (previous.value === null) {
      return blockedPublicationPlan(
        bookId,
        expected,
        { kind: 'refused', reason: 'removed' },
        entityKeys,
      );
    }
    const previousMetadata = bookMetadataOf(bookId, previous.value);
    if (expected.metadata === null || !sameBookMetadata(expected.metadata, previousMetadata)) {
      return blockedPublicationPlan(
        bookId,
        expected,
        { kind: 'deferred', reason: 'local-divergence' },
        entityKeys,
      );
    }
    bookChanged = bookPreviousId !== head.id;
  } else {
    if (expected.metadata !== null) {
      return blockedPublicationPlan(
        bookId,
        expected,
        { kind: 'deferred', reason: 'local-divergence' },
        entityKeys,
      );
    }
    bookChanged = true;
  }

  const nextMetadata: BookMetadata = bookMetadataOf(bookId, head.value);
  const highlightPlan = planHighlightProjection(
    validated,
    bookId,
    expected.state,
    observed,
    input.highlightHeads,
  );
  if (highlightPlan.block !== null) {
    return blockedPublicationPlan(bookId, expected, highlightPlan.block, entityKeys);
  }

  const observedUpdates: Record<string, string> = { ...highlightPlan.observedUpdates };
  if (bookChanged) observedUpdates[bookKey] = head.id;
  const anyApplied = bookChanged || highlightPlan.changes.length > 0;
  const resultRevision = anyApplied ? revision + 1 : revision;
  const outcome: Outcome = anyApplied
    ? { kind: 'applied', revision: resultRevision }
    : { kind: 'unchanged', revision: resultRevision };
  const entities: EntityResult[] = [
    {
      entityKey: bookKey,
      outcome: bookChanged
        ? { kind: 'applied', revision: resultRevision }
        : { kind: 'unchanged', revision: resultRevision },
    },
    ...highlightPlan.entities.map(entity => ({
      entityKey: entity.entityKey,
      outcome: entity.changed
        ? { kind: 'applied' as const, revision: resultRevision }
        : { kind: 'unchanged' as const, revision: resultRevision },
    })),
  ];

  if (!anyApplied) {
    return {
      bookId,
      result: { bookId, outcome, entities },
      projection: null,
      nextMetadata: expected.metadata ?? nextMetadata,
      nextState: highlightPlan.state,
      removed: expected.removed,
      highlightChanges: [],
      observedUpdates: {},
    };
  }

  const highlightHeads = highlightPlan.changes
    .map(change => ({ highlightId: change.highlightId, operationId: change.operationId }))
    .sort((left, right) => left.highlightId.localeCompare(right.highlightId));
  return {
    bookId,
    result: { bookId, outcome, entities },
    projection: {
      kind: 'live',
      bookHeadId: head.id,
      highlightHeads,
      nextMetadata,
      nextState: highlightPlan.state,
    },
    nextMetadata,
    nextState: highlightPlan.state,
    removed: expected.removed,
    highlightChanges: highlightPlan.changes,
    observedUpdates,
  };
}
