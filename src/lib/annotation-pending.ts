// SPDX-License-Identifier: MPL-2.0
import type { Highlight } from './model';

/** A change shown on the page but not yet saved: it waits for its Toast to end (bible 6.4, 6.7). */
export type PendingAnnotationChange =
  | { kind: 'removal'; removed: Highlight }
  /** `before` includes the survivor's old value; `after` is the survivor's new one. */
  | { kind: 'merge'; before: readonly Highlight[]; after: Highlight };

/**
 * What the page and the book map show, and therefore what a commit saves. Pure: the input list
 * is never mutated, so dropping the pending change (undo) needs no restore. The survivor of a
 * merge keeps its array position; ids absent from the list are ignored.
 */
export function shownHighlights(
  highlights: readonly Highlight[],
  pending: PendingAnnotationChange | null,
): Highlight[] {
  if (pending === null) return [...highlights];
  if (pending.kind === 'removal') return highlights.filter((h) => h.id !== pending.removed.id);
  const survivorId = pending.after.id;
  const merged = new Set(pending.before.map((h) => h.id));
  return highlights.flatMap((h) => {
    if (h.id === survivorId) return [pending.after];
    return merged.has(h.id) ? [] : [h];
  });
}

/** Same rule as shownHighlights; named for the commit so the call site says what it does. */
export const committedHighlights: typeof shownHighlights = shownHighlights;

/** IDs a pending change holds: removal gives the removed id; merge gives every before id. */
export function heldIds(pending: PendingAnnotationChange | null): ReadonlySet<string> {
  if (pending === null) return new Set();
  if (pending.kind === 'removal') return new Set([pending.removed.id]);
  return new Set(pending.before.map((h) => h.id));
}
