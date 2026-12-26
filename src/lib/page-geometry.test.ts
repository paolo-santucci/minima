// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { pageGeometry, MEASURE_EM } from './page-geometry';

/** The paginator's own arithmetic (vendor/foliate-js/paginator.js), to check what a reader gets. */
function render(width: number, g: ReturnType<typeof pageGeometry>) {
  const gap = parseFloat(g.gap) / 100;
  const size = Math.min(g.maxInlineSize * g.columns, width * (1 - gap));
  const columnGap = gap / (1 - gap) * size;
  const divisor = Math.min(g.columns, Math.ceil(size / g.maxInlineSize - 1e-9));
  const text = size / divisor - columnGap;
  return { text, divisor, columnGap, side: (width - divisor * text - (divisor - 1) * columnGap) / 2 };
}
const layout = (width: number, margin = 24, size = 100) => pageGeometry({ width, margin, size, font: 'serif' });

describe('pageGeometry (bible §4.4)', () => {
  it('gives a narrow page exactly the chosen side margin', () => {
    for (const margin of [12, 24, 48]) {
      const page = render(390, layout(390, margin));
      expect(page.divisor).toBe(1);
      expect(page.side).toBeCloseTo(margin, 1);
    }
  });
  it('caps the line at the measure on a wider page', () => {
    const page = render(800, layout(800));
    expect(page.divisor).toBe(1);
    expect(page.text).toBeCloseTo(MEASURE_EM.serif * 16, 1);
    expect(page.side).toBeGreaterThan(24);
  });
  it('keeps the same number of characters at any text size', () => {
    expect(render(1200, layout(1200, 24, 80)).text).toBeCloseTo(MEASURE_EM.serif * 12.8, 1);
  });
  it('keeps one column where two full measures do not fit', () => {
    expect(layout(900).columns).toBe(1);
    expect(layout(1024).columns).toBe(1);
  });
  it('gives the Scroll layout one capped column and the chosen margin at any width', () => {
    // The paginator pads a scrolled page by g / (1 - g) of its width on each side.
    const side = (width: number, g: string) => { const gap = parseFloat(g) / 100; return gap / (1 - gap) * width; };
    for (const width of [390, 1400]) {
      const page = pageGeometry({ width, margin: 24, size: 100, font: 'serif', layout: 'scroll' });
      expect(side(width, page.gap)).toBeCloseTo(24, 5);
      expect(page).toMatchObject({ maxInlineSize: MEASURE_EM.serif * 16, columns: 1 });
    }
  });
  it('shows two full measures with a gap of two margins when they fit', () => {
    const page = render(1400, layout(1400));
    expect(page.divisor).toBe(2);
    expect(page.text).toBeCloseTo(MEASURE_EM.serif * 16, 1);
    expect(page.columnGap).toBeCloseTo(48, 1);
  });
});
