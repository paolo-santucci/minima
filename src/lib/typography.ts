/* SPDX-License-Identifier: MPL-2.0 */
import { pageInk, type AppearanceName } from './appearance';
/** How the book moves (bible §4.4): one page at a time, or a continuous scroll through each chapter. */
export type PageLayout = 'pages' | 'scroll';
/** Reading type (bible §4.3). `original` keeps the publisher's font; `left` is ragged right. */
export interface Typography {
  font: 'serif' | 'sans' | 'original';
  size: number;
  lineHeight: number;
  margin: number;
  align: 'justify' | 'left';
  layout: PageLayout;
}
export const DEFAULT_TYPOGRAPHY: Typography = { font: 'serif', size: 100, lineHeight: 1.65, margin: 24, align: 'justify', layout: 'pages' };
/**
 * The layout the page really gets: E-ink has pages only (bible §8.2). The choice itself is kept, so it
 * applies again when the reader goes back to Paper or Night.
 */
export const pageLayout = (appearance: AppearanceName, typography: Typography): PageLayout =>
  appearance === 'eink' ? 'pages' : typography.layout;
/** The families the bundled faces are registered under (see reading-fonts.ts), with system fallbacks. */
const FAMILIES = {
  serif: "'minima Literata', Georgia, serif",
  sans: "'minima Atkinson', system-ui, sans-serif",
} as const;
const within = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

export function normalizeTypography(value: unknown): Typography {
  const v = value && typeof value === 'object' ? value as Partial<Typography> : {};
  return {
    font: v.font === 'sans' || v.font === 'original' ? v.font : 'serif',
    size: within(v.size, 80, 180, DEFAULT_TYPOGRAPHY.size),
    lineHeight: within(v.lineHeight, 1.2, 2.2, DEFAULT_TYPOGRAPHY.lineHeight),
    margin: within(v.margin, 12, 48, DEFAULT_TYPOGRAPHY.margin),
    align: v.align === 'left' ? 'left' : 'justify',
    layout: v.layout === 'scroll' ? 'scroll' : 'pages',
  };
}
/**
 * The CSS injected into the publication. `fontFaces` carries the @font-face
 * rules for the bundled fonts, which the frame can only load from blob URLs.
 * Justified text is hyphenated; the WebView hyphenates by the book's language.
 * `moreContrast` (`prefers-contrast: more`) gives the book the same raised ink as the chrome (bible §4.1).
 */
export function readerCSS(appearance: AppearanceName, typography: Typography, fontFaces = '', moreContrast = false): string {
  const t = normalizeTypography(typography);
  const family = t.font === 'original' ? '' : 'font-family: ' + FAMILIES[t.font] + ' !important; ';
  const align = t.align === 'justify'
    ? 'text-align: justify; hyphens: auto; -webkit-hyphens: auto;'
    : 'text-align: start; hyphens: manual; -webkit-hyphens: manual;';
  // The paginator leaves no space above and below a scrolled chapter; its text would touch the screen's edge.
  const ends = pageLayout(appearance, t) === 'scroll' ? 'padding-block: ' + t.margin + 'px !important; ' : '';
  return fontFaces + 'html { font-size: ' + t.size + '% !important; } body { ' + family + ends + 'line-height: ' + t.lineHeight + ' !important; color: ' +
    pageInk(appearance, moreContrast) + ' !important; background: transparent !important; } p { orphans: 2; widows: 2; ' + align + ' }';
}
const KEY = 'minima.typography.v1';
export function loadTypography(): Typography {
  try { return normalizeTypography(JSON.parse(localStorage.getItem(KEY) ?? 'null')); }
  catch { return { ...DEFAULT_TYPOGRAPHY }; }
}
export function saveTypography(value: Typography): void {
  localStorage.setItem(KEY, JSON.stringify(normalizeTypography(value)));
}
