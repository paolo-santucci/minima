// SPDX-License-Identifier: MPL-2.0
/**
 * Where a card that hangs under a button, a book or a passage sits (bible §6.3.1, §6.4, §6.6).
 * Pure geometry: no DOM or Svelte access, so it is tested without a browser.
 */
import type { AnchorRect } from './selection-bar-placement';

/** What a card hangs from: an element, or a passage that has no element of its own. Read again at each placement. */
export interface CardAnchor { getBoundingClientRect(): AnchorRect }
/** The edge the card shares with its anchor: `start` the left one, `end` the right one. */
export type CardAlign = 'start' | 'end';
export interface CardPlacement { top: number; left: number; maxHeight: number }

/** space.2: the gap between the anchor and the card. */
export const CARD_GAP = 8;
/** space.4: what stays free between the card and the window's edges. */
export const CARD_MARGIN = 16;
/** Less room than this under the anchor would leave a sliver to scroll in. */
export const MIN_ROOM = 320;

/**
 * Under the anchor, with one side edge aligned. A card taller than the room below scrolls inside
 * itself; when that room is too small to be useful, the card goes over the anchor, and it covers
 * the anchor only when it does not fit there either.
 */
export function placeCard(
  anchor: AnchorRect,
  card: { width: number; height: number },
  viewport: { width: number; height: number },
  align: CardAlign = 'end',
): CardPlacement {
  const aligned = align === 'start' ? anchor.left : anchor.right - card.width;
  const left = Math.max(CARD_MARGIN, Math.min(aligned, viewport.width - CARD_MARGIN - card.width));

  const lowest = viewport.height - CARD_MARGIN;
  const under = anchor.bottom + CARD_GAP;
  const roomUnder = lowest - under;
  if (under >= CARD_MARGIN && roomUnder >= Math.min(card.height, MIN_ROOM)) return { top: under, left, maxHeight: roomUnder };

  const over = anchor.top - CARD_GAP;
  const roomOver = over - CARD_MARGIN;
  if (over <= lowest && roomOver >= card.height) return { top: over - card.height, left, maxHeight: roomOver };

  return { top: Math.max(CARD_MARGIN, lowest - card.height), left, maxHeight: Math.max(0, lowest - CARD_MARGIN) };
}
