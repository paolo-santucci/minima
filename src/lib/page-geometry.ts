/* SPDX-License-Identifier: MPL-2.0 */
import type { PageLayout, Typography } from './typography';

/**
 * The measure per font, in em of the reader's text size: about 66 characters, never above 75
 * (bible §4.4, Bringhurst and Dyson). `original` is an estimate, since the publisher picks the face.
 */
export const MEASURE_EM = { serif: 32, sans: 30, original: 30 } as const;

/** The values the paginator takes: its gap is a percentage of the page width, not a length. */
export interface PageGeometry { gap: string; maxInlineSize: number; columns: 1 | 2 }

/**
 * Turns the bible's page geometry into paginator values for a page `width` CSS pixels wide.
 * One column: the side margin is `margin` until the line reaches the measure. Two columns only
 * when two full measures fit, `2 × margin` apart. Scroll has one column at any width.
 */
export function pageGeometry(page: { width: number; margin: number; size: number; font: Typography['font']; layout?: PageLayout }): PageGeometry {
  const { width, margin } = page;
  const measure = MEASURE_EM[page.font] * 16 * page.size / 100;
  if (page.layout === 'scroll') {
    // Scrolled, the paginator pads each side by g / (1 - g) of the width and caps the text itself.
    return { gap: percent(margin / (width + margin)), maxInlineSize: measure, columns: 1 };
  }
  if (width >= 2 * measure + 4 * margin) {
    const gap = 2 * margin;
    const container = 2 * (measure + gap);
    return { gap: percent(gap / (container + gap)), maxInlineSize: measure + gap, columns: 2 };
  }
  // The paginator's column gap is g / (1 - g) of its container, and it pads each side by half of it.
  const g = Math.min(0.25, margin / width);
  return { gap: percent(g), maxInlineSize: measure + g * measure / (1 - 2 * g), columns: 1 };
}

const percent = (fraction: number): string => fraction * 100 + '%';
