/* SPDX-License-Identifier: MPL-2.0 */
import type { Highlight, ReadingState } from '../model';
import { heads, mergeJournals, type Journal } from './journal';

export interface HighlightProjection {
  state: ReadingState;
  /** Advance these versions only in the same transaction as the reader state. */
  observedUpdates: Record<string, string>;
  /** Conflicting journal heads or local values not matching the observed version. */
  deferred: string[];
}

function sameHighlight(a: Highlight | null, b: Highlight | null): boolean {
  if (a === null || b === null) return a === b;
  return a.id === b.id && a.cfi === b.cfi && a.section === b.section &&
    a.chapter === b.chapter && a.offset === b.offset && a.text === b.text &&
    a.note === b.note && a.createdAt === b.createdAt;
}

/** Project only unambiguous highlights for a live book.
 * A caller must atomically compare the original state, journal revision and
 * absence of pending edits before applying the state and observed updates.
 * This pure function never changes the journal or chooses a progress position.
 */
export function projectHighlights(journal: Journal, state: ReadingState,
  observed: Readonly<Record<string, string>>): HighlightProjection {
  const validated = mergeJournals(journal);
  const versions = heads(validated);
  const result: HighlightProjection = {state, observedUpdates:{}, deferred:[]};
  const bookKey = state.id + '/book';
  const bookHeads = versions.get(bookKey);
  if (!bookHeads || bookHeads.length !== 1 || bookHeads[0].value === null) {
    if (bookHeads) result.deferred.push(bookKey);
    return result;
  }
  const byId = new Map(validated.operations.map(op => [op.id, op]));
  const local = new Map(state.highlights.map(h => [h.id, h]));
  if (local.size !== state.highlights.length) throw new Error('Duplicate local highlight');
  for (const [key, candidates] of versions) {
    const next = candidates[0];
    if (next.kind !== 'highlight' || next.bookId !== state.id) continue;
    if (candidates.length !== 1) {
      result.deferred.push(key);
      continue;
    }
    const previousId = observed[key];
    const previous = previousId === undefined ? undefined : byId.get(previousId);
    if (previousId !== undefined && (!previous || previous.kind !== 'highlight' ||
        previous.bookId !== state.id || previous.highlightId !== next.highlightId)) {
      throw new Error('Invalid observed highlight version');
    }
    const current = local.get(next.highlightId) ?? null;
    const expected = previous?.kind === 'highlight' ? previous.value : null;
    if (!sameHighlight(current, expected)) {
      result.deferred.push(key);
      continue;
    }
    if (previousId === next.id) continue;
    if (next.value === null) local.delete(next.highlightId);
    else local.set(next.highlightId, {...next.value});
    result.observedUpdates[key] = next.id;
  }
  if (Object.keys(result.observedUpdates).length) {
    result.state = {...state, highlights:[...local.values()]};
  }
  return result;
}
