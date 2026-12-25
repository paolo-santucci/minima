// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { CARD_GAP, CARD_MARGIN, placeCard } from './anchored-card';

const WINDOW = { width: 1200, height: 800 };

describe('placeCard', () => {
  it('hangs under the button with the right edges aligned', () => {
    expect(placeCard({ bottom: 200, right: 960 }, 450, WINDOW)).toEqual({ top: 200 + CARD_GAP, right: 240, maxHeight: 800 - 16 - 208 });
  });
  it('stays under the button and scrolls when it is somewhat taller than the room', () => {
    const placed = placeCard({ bottom: 400, right: 960 }, 450, WINDOW);
    expect(placed.top).toBe(408);
    expect(placed.maxHeight).toBeLessThan(450);
  });
  it('moves up when the button is near the bottom edge', () => {
    expect(placeCard({ bottom: 780, right: 960 }, 450, WINDOW).top).toBe(800 - CARD_MARGIN - 450);
  });
  it('never leaves the window, whatever its size', () => {
    const placed = placeCard({ bottom: 300, right: 840 }, 450, { width: 844, height: 360 });
    expect(placed).toEqual({ top: CARD_MARGIN, right: CARD_MARGIN, maxHeight: 360 - 2 * CARD_MARGIN });
  });
  it('keeps to the window when the button has scrolled above it', () => {
    expect(placeCard({ bottom: -60, right: 960 }, 450, WINDOW).top).toBeGreaterThanOrEqual(CARD_MARGIN);
  });
});
