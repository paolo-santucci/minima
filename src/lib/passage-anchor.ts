// SPDX-License-Identifier: MPL-2.0
/**
 * The part of a passage that something can hang under (bible §6.4, the note card).
 * Pure geometry: no DOM, Svelte or engine access, so it is tested without a browser.
 */
import type { AnchorRect } from './selection-bar-placement';

const isVisible = (rect: AnchorRect, page: AnchorRect): boolean =>
  rect.right > rect.left && rect.bottom > rect.top
  && rect.right > page.left && rect.left < page.right && rect.bottom > page.top && rect.top < page.bottom;

/**
 * The box around the last lines of a passage that the page shows, or null when it shows none.
 * `rects` are in reading order. The box around the whole passage would not do: a passage that goes on
 * in the next column or on the next page would give one as tall as the page.
 */
export function lastVisibleLines(rects: readonly AnchorRect[], page: AnchorRect): AnchorRect | null {
  const visible = rects.filter(rect => isVisible(rect, page));
  let box = visible.pop();
  if (!box) return null;
  // Backwards the lines climb the column. The first one clearly lower is the foot of the column before.
  for (const rect of visible.reverse()) {
    const lineHeight = rect.bottom - rect.top;
    if (rect.top > box.top + lineHeight) break;
    box = {
      top: Math.min(box.top, rect.top), left: Math.min(box.left, rect.left),
      bottom: Math.max(box.bottom, rect.bottom), right: Math.max(box.right, rect.right),
    };
  }
  return box;
}
