// SPDX-License-Identifier: MPL-2.0
/**
 * Where a card that hangs under a button sits (bible §6.6, the View card).
 * Pure geometry: no DOM or Svelte access, so it is tested without a browser.
 */

/** The button, in window CSS pixels. */
export interface ButtonRect { bottom: number; right: number }
/** `right` is the distance from the window's right edge, so the card needs no width to be placed. */
export interface CardPlacement { top: number; right: number; maxHeight: number }

/** space.2: the gap between the button and the card. */
export const CARD_GAP = 8;
/** space.4: what stays free between the card and the window's edges. */
export const CARD_MARGIN = 16;
/** Less room than this under the button would leave a sliver to scroll in. */
export const MIN_ROOM = 320;

/**
 * Under the button, with the right edges aligned. A card taller than the room below scrolls inside
 * itself; when that room is too small to be useful, the card moves up over the button instead.
 */
export function placeCard(button: ButtonRect, cardHeight: number, viewport: { width: number; height: number }): CardPlacement {
  const right = Math.max(CARD_MARGIN, viewport.width - button.right);
  const under = button.bottom + CARD_GAP;
  const room = viewport.height - CARD_MARGIN - under;
  if (under >= CARD_MARGIN && room >= Math.min(cardHeight, MIN_ROOM)) return { top: under, right, maxHeight: room };
  const maxHeight = Math.max(0, viewport.height - 2 * CARD_MARGIN);
  return { top: Math.max(CARD_MARGIN, viewport.height - CARD_MARGIN - cardHeight), right, maxHeight };
}
