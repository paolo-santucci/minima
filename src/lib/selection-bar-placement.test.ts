// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { placeSelectionBar, type AnchorRect } from './selection-bar-placement';

const BAR = { width: 232, height: 64 };
const GAP = 8;
const phone = { width: 390, height: 844, insetTop: 0, insetBottom: 0 };
const desktop = { width: 1280, height: 800, insetTop: 0, insetBottom: 0 };

function rect(top: number, left: number, bottom: number, right: number): AnchorRect {
  return { top, left, bottom, right };
}

function intersects(a: AnchorRect, p: { top: number; left: number }): boolean {
  return p.left < a.right && p.left + BAR.width > a.left && p.top < a.bottom && p.top + BAR.height > a.top;
}

describe.each([
  ['phone', phone],
  ['desktop', desktop],
])('placeSelectionBar on %s', (_name, viewport) => {
  const mid = rect(viewport.height / 2 - 10, viewport.width / 2 - 40, viewport.height / 2 + 10, viewport.width / 2 + 40);

  it('puts the bar below a coarse-pointer anchor with an 8 px gap', () => {
    const p = placeSelectionBar(mid, BAR, viewport, 'coarse');
    expect(p.side).toBe('below');
    expect(p.top - mid.bottom).toBe(GAP);
  });

  it('puts the bar above a fine-pointer anchor with an 8 px gap', () => {
    const p = placeSelectionBar(mid, BAR, viewport, 'fine');
    expect(p.side).toBe('above');
    expect(mid.top - (p.top + BAR.height)).toBe(GAP);
  });

  it('flips below when a fine-pointer anchor is near the top', () => {
    const a = rect(20, 100, 40, 180);
    const p = placeSelectionBar(a, BAR, viewport, 'fine');
    expect(p.side).toBe('below');
    expect(intersects(a, p)).toBe(false);
  });

  it('flips above when a coarse-pointer anchor ends 20 px from the bottom', () => {
    const a = rect(viewport.height - 40, 100, viewport.height - 20, 180);
    const p = placeSelectionBar(a, BAR, viewport, 'coarse');
    expect(p.side).toBe('above');
    expect(intersects(a, p)).toBe(false);
  });

  it('clamps left to 0 for an anchor at the far left', () => {
    expect(placeSelectionBar(rect(300, 0, 320, 20), BAR, viewport, 'fine').left).toBe(0);
  });

  it('clamps left to width - bar.width for an anchor at the far right', () => {
    const a = rect(300, viewport.width - 20, 320, viewport.width);
    expect(placeSelectionBar(a, BAR, viewport, 'fine').left).toBe(viewport.width - BAR.width);
  });

  it('centres the bar on the anchor when there is room', () => {
    expect(placeSelectionBar(mid, BAR, viewport, 'fine').left).toBe((mid.left + mid.right) / 2 - BAR.width / 2);
  });

  it('keeps the bar inside the safe-area-reduced viewport', () => {
    const inset = { ...viewport, insetTop: 47, insetBottom: 34 };
    const cases: [AnchorRect, 'coarse' | 'fine'][] = [
      [rect(50, 100, 70, 180), 'fine'],
      [rect(inset.height - 60, 100, inset.height - 40, 180), 'coarse'],
      [mid, 'coarse'],
      [mid, 'fine'],
    ];
    for (const [a, pointer] of cases) {
      const p = placeSelectionBar(a, BAR, inset, pointer);
      expect(p.top).toBeGreaterThanOrEqual(inset.insetTop);
      expect(p.top + BAR.height).toBeLessThanOrEqual(inset.height - inset.insetBottom);
    }
  });

  it('uses the side with more room and clamps inside when the anchor fills the viewport', () => {
    const full = rect(0, 0, viewport.height, viewport.width);
    for (const pointer of ['coarse', 'fine'] as const) {
      const p = placeSelectionBar(full, BAR, viewport, pointer);
      expect(p.top).toBeGreaterThanOrEqual(0);
      expect(p.top + BAR.height).toBeLessThanOrEqual(viewport.height);
      expect(p.left).toBeGreaterThanOrEqual(0);
      expect(p.left + BAR.width).toBeLessThanOrEqual(viewport.width);
    }
  });

  it('picks the larger side when neither fits', () => {
    // Room above 50 and below 20, both under bar.height + 8 = 72.
    const moreAbove = rect(50, 100, viewport.height - 20, 200);
    expect(placeSelectionBar(moreAbove, BAR, viewport, 'coarse').side).toBe('above');
    // Room above 20 and below 50.
    const moreBelow = rect(20, 100, viewport.height - 50, 200);
    expect(placeSelectionBar(moreBelow, BAR, viewport, 'fine').side).toBe('below');
  });

  // A keep-out band at the top (the Undo toast) is the viewport's insetTop: the bar yields to it.
  describe('with a keep-out band at the top', () => {
    const toastBottom = 84;
    const band = { ...phone, insetTop: toastBottom + GAP };

    it('flips a fine-pointer bar below when the room above ends at the band', () => {
      const a = rect(120, 100, 140, 180); // 120 px from the top edge, but only 28 px under the band
      expect(placeSelectionBar(a, BAR, phone, 'fine').side).toBe('above');
      const p = placeSelectionBar(a, BAR, band, 'fine');
      expect(p.side).toBe('below');
      expect(p.top - a.bottom).toBe(GAP);
    });

    it('keeps the bar above when it fits under the band', () => {
      const a = rect(300, 100, 320, 180);
      const p = placeSelectionBar(a, BAR, band, 'fine');
      expect(p.side).toBe('above');
      expect(p.top).toBeGreaterThanOrEqual(band.insetTop);
    });

    it('clamps to the band only when neither side fits', () => {
      const full = rect(0, 0, phone.height, phone.width);
      const p = placeSelectionBar(full, BAR, band, 'fine');
      expect(p.top).toBeGreaterThanOrEqual(band.insetTop);
      expect(p.top + BAR.height).toBeLessThanOrEqual(phone.height);
    });

    it('never places a bar that fits on a side inside the band', () => {
      for (let top = 0; top < 400; top += 10) {
        const a = rect(top, 100, top + 20, 180);
        for (const pointer of ['coarse', 'fine'] as const) {
          expect(placeSelectionBar(a, BAR, band, pointer).top).toBeGreaterThanOrEqual(band.insetTop);
        }
      }
    });
  });

  it('never returns a negative left for a bar wider than the viewport', () => {
    const narrow = { ...viewport, width: 200 };
    expect(placeSelectionBar(rect(300, 50, 320, 150), BAR, narrow, 'fine').left).toBe(0);
  });

  it('returns finite numbers for degenerate anchors and is deterministic', () => {
    const anchors = [
      rect(100, 100, 100, 100),
      rect(-500, -500, -480, -400),
      rect(viewport.height + 900, viewport.width + 900, viewport.height + 920, viewport.width + 990),
      rect(100, 100, viewport.height - 100, 300),
    ];
    for (const a of anchors) {
      for (const pointer of ['coarse', 'fine'] as const) {
        const p = placeSelectionBar(a, BAR, viewport, pointer);
        expect(Number.isFinite(p.top)).toBe(true);
        expect(Number.isFinite(p.left)).toBe(true);
        expect(placeSelectionBar(a, BAR, viewport, pointer)).toEqual(p);
      }
    }
  });
});
