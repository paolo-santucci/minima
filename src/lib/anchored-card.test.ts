// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { CARD_GAP, CARD_MARGIN, placeCard } from './anchored-card';

const WINDOW = { width: 1200, height: 800 };
const CARD = { width: 288, height: 450 };
/** A 48 px button whose right edge is at 960. */
const button = (bottom: number) => ({ top: bottom - 48, bottom, left: 912, right: 960 });
/** One line of text, 24 px high. */
const line = (top: number, left = 300, right = 700) => ({ top, bottom: top + 24, left, right });

describe('placeCard', () => {
  it('hangs under the button with the right edges aligned', () => {
    expect(placeCard(button(200), CARD, WINDOW)).toEqual({ top: 200 + CARD_GAP, left: 960 - 288, maxHeight: 800 - 16 - 208 });
  });
  it('hangs under a line of text with the left edges aligned', () => {
    expect(placeCard(line(200), { width: 384, height: 240 }, WINDOW, 'start')).toMatchObject({ top: 224 + CARD_GAP, left: 300 });
  });
  it('stays under the anchor and scrolls when it is somewhat taller than the room', () => {
    const placed = placeCard(button(400), CARD, WINDOW);
    expect(placed.top).toBe(408);
    expect(placed.maxHeight).toBeLessThan(450);
  });
  it('goes over the anchor, without covering it, when there is no room under it', () => {
    const placed = placeCard(line(700), { width: 384, height: 240 }, WINDOW, 'start');
    expect(placed.top + 240).toBe(700 - CARD_GAP);
    expect(placed.maxHeight).toBeGreaterThanOrEqual(240);
  });
  it('covers the anchor only when neither side has room', () => {
    const tall = { top: 100, bottom: 780, left: 300, right: 700 };
    expect(placeCard(tall, CARD, WINDOW).top).toBe(800 - CARD_MARGIN - 450);
  });
  it('never leaves the window, whatever its size', () => {
    const placed = placeCard({ top: 252, bottom: 300, left: 792, right: 840 }, CARD, { width: 844, height: 360 });
    expect(placed).toEqual({ top: CARD_MARGIN, left: 844 - CARD_MARGIN - 288, maxHeight: 360 - 2 * CARD_MARGIN });
  });
  it.each([['end', line(200, 20, 140), CARD_MARGIN], ['start', line(200, 1100, 1190), 1200 - CARD_MARGIN - 288]] as const)(
    'aligned at the %s, it is moved back inside the side edge', (align, anchor, left) => {
      expect(placeCard(anchor, CARD, WINDOW, align).left).toBe(left);
    });
  it.each([['above', -60], ['below', 1400]])('keeps to the window when the anchor has scrolled %s it', (_side, bottom) => {
    const { top } = placeCard(button(bottom), CARD, WINDOW);
    expect(top).toBeGreaterThanOrEqual(CARD_MARGIN);
    expect(top + CARD.height).toBeLessThanOrEqual(WINDOW.height - CARD_MARGIN);
  });
});
