/* SPDX-License-Identifier: MPL-2.0 */
import { isEink, PAGE_TOKENS, pageInk, type AppearanceName } from './appearance';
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
  /** Space above each paragraph, in root text sizes; null keeps what the book sets. */
  paragraphSpacing: number | null;
}
export const DEFAULT_TYPOGRAPHY: Typography = { font: 'serif', size: 100, lineHeight: 1.65, margin: 24, align: 'justify', layout: 'pages', paragraphSpacing: null };

/** The values a setting can take. */
export interface Bounds { min: number; max: number; step: number }
export const TEXT_SIZE: Bounds = { min: 80, max: 180, step: 5 };
export const LINE_HEIGHT: Bounds = { min: 1.2, max: 2.2, step: 0.05 };
export const MARGIN: Bounds = { min: 12, max: 48, step: 4 };
export const PARAGRAPH_SPACING: Bounds = { min: 0, max: 2, step: 0.25 };

const clamp = (value: number, { min, max }: Bounds): number => Math.min(max, Math.max(min, value));
/** One step up or down inside the bounds, in whole hundredths: 1.65 + 0.05 is 1.7. */
export const stepped = (value: number, direction: 1 | -1, bounds: Bounds): number =>
  clamp(Math.round((value + direction * bounds.step) * 100) / 100, bounds);

/**
 * The layout the page really gets: E-ink has pages only (bible §8.2). The choice itself is kept, so it
 * applies again when the reader goes back to Paper or Night.
 */
export const pageLayout = (appearance: AppearanceName, typography: Typography): PageLayout =>
  isEink(appearance) ? 'pages' : typography.layout;
/** The families the bundled faces are registered under (see reading-fonts.ts), with system fallbacks. */
const FAMILIES = {
  serif: "'minima Literata', Georgia, serif",
  sans: "'minima Atkinson', system-ui, sans-serif",
} as const;
const within = <Fallback>(value: unknown, bounds: Bounds, fallback: Fallback): number | Fallback =>
  typeof value === 'number' && Number.isFinite(value) ? clamp(value, bounds) : fallback;

export function normalizeTypography(value: unknown): Typography {
  const v = value && typeof value === 'object' ? value as Partial<Typography> : {};
  return {
    font: v.font === 'sans' || v.font === 'original' ? v.font : 'serif',
    size: within(v.size, TEXT_SIZE, DEFAULT_TYPOGRAPHY.size),
    lineHeight: within(v.lineHeight, LINE_HEIGHT, DEFAULT_TYPOGRAPHY.lineHeight),
    margin: within(v.margin, MARGIN, DEFAULT_TYPOGRAPHY.margin),
    align: v.align === 'left' ? 'left' : 'justify',
    layout: v.layout === 'scroll' ? 'scroll' : 'pages',
    paragraphSpacing: within(v.paragraphSpacing, PARAGRAPH_SPACING, null),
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
  // Only above: the larger margin wins between neighbours, so a heading keeps the space it has below it.
  const paragraphs = t.paragraphSpacing === null ? '' : ' margin-block: ' + t.paragraphSpacing + 'rem 0 !important;';
  return fontFaces + selectionCSS(appearance) + 'html { font-size: ' + t.size + '% !important; } body { ' + family + ends + 'line-height: ' + t.lineHeight + ' !important; color: ' +
    pageInk(appearance, moreContrast) + ' !important; background: transparent !important; } ' + HANDLES_CSS + 'p { orphans: 2; widows: 2; ' + align + paragraphs + ' }';
}
/**
 * Keeps Android's selection handles on the selection in hyphenated paragraphs. Chromium counts the hyphen at the
 * end of a line as characters 0 and 1 of the paragraph, so it drew the start handle there when the selection began
 * at the first word. The isolation adds two invisible characters before the text, and unlike characters in
 * `content` it leaves a drop cap (`::first-letter`) alone. `:where` lets any rule of the book win.
 * WebKit draws its handles right and would lose the drop cap, so a property only WebKit has keeps it out.
 */
const HANDLES_CSS = '@supports not (-webkit-hyphenate-limit-before: 2) { :where(p)::before { content: ""; unicode-bidi: isolate; } } ';
/**
 * E-ink inverts the selected text (bible §4.1): the system's pale tint needs a slow greyscale refresh, so a
 * selection would seem not to move. Chromium thins an opaque selection colour until it is grey, and leaves alone
 * one that is a little transparent.
 */
function selectionCSS(appearance: AppearanceName): string {
  if (!isEink(appearance)) return '';
  const { ink, sheet } = PAGE_TOKENS[appearance];
  return '::selection { background-color: ' + ink + 'FE !important; color: ' + sheet + ' !important; } ';
}
const KEY = 'minima.typography.v1';
export function loadTypography(): Typography {
  try { return normalizeTypography(JSON.parse(localStorage.getItem(KEY) ?? 'null')); }
  catch { return { ...DEFAULT_TYPOGRAPHY }; }
}
export function saveTypography(value: Typography): void {
  localStorage.setItem(KEY, JSON.stringify(normalizeTypography(value)));
}
