/* SPDX-License-Identifier: MPL-2.0 */
import type { BookMetadata } from '../model';
import { heads, mergeJournals, type Journal } from './journal';

export type BookProjection =
  | { kind: 'unchanged' }
  | { kind: 'deferred'; reason: 'conflict' | 'tombstone' | 'local-divergence' | 'previously-observed-absence' }
  | { kind: 'download' | 'update'; book: BookMetadata; observedOperation: string };

function sameMetadata(a: BookMetadata, b: Omit<BookMetadata, 'id'>): boolean {
  return a.title === b.title && a.author === b.author && a.filename === b.filename;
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
    return {kind:'download',book:{id:bookId,...next.value},observedOperation:next.id};
  }
  // Existing metadata may contain a local edit not yet represented in the journal.
  if (!previous || previous.kind !== 'book' || previous.value === null || !sameMetadata(local,previous.value)) {
    return {kind:'deferred',reason:'local-divergence'};
  }
  if (previousId === next.id) return {kind:'unchanged'};
  return {kind:'update',book:{id:bookId,...next.value},observedOperation:next.id};
}
