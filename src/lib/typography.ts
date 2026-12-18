/* SPDX-License-Identifier: MPL-2.0 */
import { PAGE_TOKENS, type AppearanceName } from './appearance';
export interface Typography {
  font: 'serif' | 'sans';
  size: number;
  lineHeight: number;
  margin: number;
}
export const DEFAULT_TYPOGRAPHY: Typography = { font: 'serif', size: 100, lineHeight: 1.65, margin: 24 };
const within = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

export function normalizeTypography(value: unknown): Typography {
  const v = value && typeof value === 'object' ? value as Partial<Typography> : {};
  return {
    font: v.font === 'sans' ? 'sans' : 'serif',
    size: within(v.size, 80, 180, DEFAULT_TYPOGRAPHY.size),
    lineHeight: within(v.lineHeight, 1.2, 2.2, DEFAULT_TYPOGRAPHY.lineHeight),
    margin: within(v.margin, 12, 48, DEFAULT_TYPOGRAPHY.margin),
  };
}
export function readerCSS(appearance: AppearanceName, typography: Typography): string {
  const t = normalizeTypography(typography);
  const font = t.font === 'sans' ? 'system-ui, sans-serif' : 'Georgia, serif';
  return 'html { font-size: ' + t.size + '% !important; } body { font-family: ' + font +
    ' !important; line-height: ' + t.lineHeight + ' !important; color: ' +
    PAGE_TOKENS[appearance].ink + ' !important; background: transparent !important; } p { orphans: 2; widows: 2; }';
}
const KEY = 'minima.typography.v1';
export function loadTypography(): Typography {
  try { return normalizeTypography(JSON.parse(localStorage.getItem(KEY) ?? 'null')); }
  catch { return { ...DEFAULT_TYPOGRAPHY }; }
}
export function saveTypography(value: Typography): void {
  localStorage.setItem(KEY, JSON.stringify(normalizeTypography(value)));
}
