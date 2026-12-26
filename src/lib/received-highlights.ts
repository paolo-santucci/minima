/* SPDX-License-Identifier: MPL-2.0 */
import type { Highlight } from './model';
import { sameHighlight } from './sync/materialization-contract';

/** The stored highlights of one book before and after a synchronization changed them. */
export interface ReceivedHighlights {
  readonly before: readonly Highlight[];
  readonly after: readonly Highlight[];
}

const byId = (highlights: readonly Highlight[]) => new Map(highlights.map(item => [item.id, item]));

/**
 * Brings what was received into highlights that were read before it arrived. A highlight the reader
 * added, edited or removed since then keeps the reader's version. Applying it twice changes nothing.
 */
export function withReceived(current: readonly Highlight[], { before, after }: ReceivedHighlights): Highlight[] {
  const old = byId(before);
  const stored = byId(after);
  const held = new Set(current.map(item => item.id));
  const kept = current.flatMap(item => {
    const untouched = old.has(item.id) && sameHighlight(old.get(item.id)!, item);
    if (!untouched) return [item];
    const next = stored.get(item.id);
    return next ? [next] : [];
  });
  return [...kept, ...after.filter(item => !old.has(item.id) && !held.has(item.id))];
}

/** The marks to take off the page and the ones to draw when `from` becomes `to`. */
export function changedMarks(from: readonly Highlight[], to: readonly Highlight[]): { gone: Highlight[]; arrived: Highlight[] } {
  const [old, next] = [byId(from), byId(to)];
  return {
    gone: from.filter(item => !sameHighlight(item, next.get(item.id) ?? null)),
    arrived: to.filter(item => !sameHighlight(item, old.get(item.id) ?? null)),
  };
}
