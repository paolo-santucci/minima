// SPDX-License-Identifier: MPL-2.0
/**
 * Where the selection bar sits relative to the text it acts on (FR-05).
 * Pure geometry: no DOM, Svelte or engine access, so it is tested without a browser.
 */

/** A rectangle in window CSS pixels. */
export interface AnchorRect { top: number; left: number; bottom: number; right: number }
export interface BarPlacement { top: number; left: number; side: 'above' | 'below' }

/** space.2 of the design bible: the gap between the anchor and the bar. */
export const GAP = 8;

/**
 * Coarse pointer: below the anchor (the OS selection menu is above). Fine pointer: above.
 * Flips when the preferred side lacks bar.height + 8 px inside the viewport's safe area;
 * when neither side fits, the side with more room is used and the bar is clamped inside the
 * viewport. Horizontally centred on the anchor and clamped to the viewport. It never intersects
 * the anchor unless the anchor leaves no room on either side (EC-32).
 */
export function placeSelectionBar(
  anchor: AnchorRect,
  bar: { width: number; height: number },
  viewport: { width: number; height: number; insetTop: number; insetBottom: number },
  pointer: 'coarse' | 'fine',
): BarPlacement {
  const minTop = viewport.insetTop;
  const maxBottom = viewport.height - viewport.insetBottom;
  const needed = bar.height + GAP;
  const roomAbove = anchor.top - minTop;
  const roomBelow = maxBottom - anchor.bottom;

  const preferred = pointer === 'coarse' ? 'below' : 'above';
  const other = preferred === 'below' ? 'above' : 'below';
  const room = { above: roomAbove, below: roomBelow };
  let side: 'above' | 'below';
  if (room[preferred] >= needed) side = preferred;
  else if (room[other] >= needed) side = other;
  else side = room[other] > room[preferred] ? other : preferred;

  const rawTop = side === 'above' ? anchor.top - GAP - bar.height : anchor.bottom + GAP;
  // Clamp last: it only moves the bar when neither side had room or the anchor is off-screen.
  const top = Math.min(Math.max(rawTop, minTop), Math.max(minTop, maxBottom - bar.height));
  const centred = (anchor.left + anchor.right) / 2 - bar.width / 2;
  const left = Math.min(Math.max(centred, 0), Math.max(0, viewport.width - bar.width));
  return { top, left, side };
}
