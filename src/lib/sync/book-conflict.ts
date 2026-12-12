/* SPDX-License-Identifier: MPL-2.0 */
import { heads, mergeJournals, type Change, type Journal } from './journal';

/** Explicit review of one catalog conflict at a displayed journal revision. */
export interface BookConflictSelection {
  revision: number;
  bookId: string;
  headIds: readonly string[];
  selectedId: string;
}

export interface BookConflictPlan {
  change: Extract<Change,{kind:'book'}>;
  parents: string[];
}

/** Prepare a causal resolution only if every current head was reviewed.
 * A null result requires a fresh review (or a separate large-conflict policy).
 * A selected tombstone is only a journal change, never permission to erase bytes.
 * The caller must enforce the displayed revision and an atomic persistence guard.
 */
export function planBookConflict(journal: Journal, selection: BookConflictSelection): BookConflictPlan | null {
  const candidates = heads(mergeJournals(journal)).get(selection.bookId+'/book') ?? [];
  if (candidates.length < 2 || candidates.length > 128 || candidates.length !== selection.headIds.length) return null;
  const parents = candidates.map(candidate=>candidate.id).sort();
  const reviewed = [...selection.headIds].sort();
  if (parents.some((id,index)=>id !== reviewed[index])) return null;
  const chosen = candidates.find(candidate=>candidate.id === selection.selectedId);
  if (!chosen || chosen.kind !== 'book') return null;
  return {change:{kind:'book',bookId:chosen.bookId,value:chosen.value},parents};
}
