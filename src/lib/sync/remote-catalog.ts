/* SPDX-License-Identifier: MPL-2.0 */
import type { BookMetadata } from '../model';
import { bookMetadataOf, heads, mergeJournals, type BookEnrichment, type Journal } from './journal';

export interface CatalogVersion {
  operationId: string;
  metadata: BookMetadata | null;
  /** What else the reader can edit, so that two versions with one title can be told apart (LIB-021). */
  facts?: Pick<BookEnrichment, 'published' | 'series' | 'seriesIndex'>;
}

export interface RemoteCatalogEntry {
  bookId: string;
  status: 'live' | 'conflict' | 'tombstone';
  versions: CatalogVersion[];
  observedOperation: string | null;
}

/** Present the last merged journal, not a live provider listing. All competing
 * heads (including deletion) remain visible. Observation is not proof of local
 * bytes or permission to download; the selected-book path rechecks both.
 * Only book heads are traversed, without reading publications or changing state.
 * A recorded observation must be a book operation for that same identity; a
 * foreign or unknown observation is rejected instead of authorizing a transfer.
 */
export function remoteCatalog(journal: Journal, observed: Readonly<Record<string, string>>): RemoteCatalogEntry[] {
  const validated = mergeJournals(journal);
  const byId = new Map(validated.operations.map(op => [op.id, op]));
  const entries: RemoteCatalogEntry[] = [];
  for (const [key, candidates] of heads(validated)) {
    const versions: CatalogVersion[] = [];
    for (const op of candidates) {
      if (op.kind !== 'book') continue;
      if (op.value === null) { versions.push({operationId:op.id,metadata:null}); continue; }
      const {published = null,series = null,seriesIndex = null} = op.value;
      versions.push({operationId:op.id,metadata:bookMetadataOf(op.bookId,op.value),facts:{published,series,seriesIndex}});
    }
    if (!versions.length) continue;
    const bookId = key.slice(0,-'/book'.length);
    const observedId = observed[key];
    if (observedId !== undefined) {
      const observedOperation = byId.get(observedId);
      if (!observedOperation || observedOperation.kind !== 'book' || observedOperation.bookId !== bookId) {
        throw new Error('Invalid observed book version');
      }
    }
    const status = versions.length > 1 ? 'conflict' : versions[0].metadata === null ? 'tombstone' : 'live';
    entries.push({bookId,status,versions,observedOperation:observedId ?? null});
  }
  return entries.sort((a,b)=>a.bookId.localeCompare(b.bookId));
}
