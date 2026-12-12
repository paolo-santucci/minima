/* SPDX-License-Identifier: MPL-2.0 */
import type { BookMetadata } from '../model';
import { heads, mergeJournals, type Journal } from './journal';

export interface CatalogVersion {
  operationId: string;
  metadata: BookMetadata | null;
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
 */
export function remoteCatalog(journal: Journal, observed: Readonly<Record<string, string>>): RemoteCatalogEntry[] {
  const validated = mergeJournals(journal);
  const entries: RemoteCatalogEntry[] = [];
  for (const [key, candidates] of heads(validated)) {
    const versions: CatalogVersion[] = [];
    for (const op of candidates) {
      if (op.kind !== 'book') continue;
      versions.push({operationId:op.id,metadata:op.value === null ? null : {id:op.bookId,...op.value}});
    }
    if (!versions.length) continue;
    const bookId = key.slice(0,-'/book'.length);
    const status = versions.length > 1 ? 'conflict' : versions[0].metadata === null ? 'tombstone' : 'live';
    entries.push({bookId,status,versions,observedOperation:observed[key] ?? null});
  }
  return entries.sort((a,b)=>a.bookId.localeCompare(b.bookId));
}
