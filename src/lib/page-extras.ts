// SPDX-License-Identifier: MPL-2.0
/**
 * What the reading page shows besides the book, and how taps on it behave
 * (bible §6.5, items 7 and 8). All extras are off by default, so the clean
 * page stays the default (P1). Device-local, like typography (UX-015).
 */
import { normalizeTapPreset, type TapPreset } from './tap-zones';

export interface PageExtras {
  /** The chapter title at the top of the page. */
  runningHead: boolean;
  clock: boolean;
  battery: boolean;
  tapZones: TapPreset;
}

export const DEFAULT_PAGE_EXTRAS: PageExtras = { runningHead: false, clock: false, battery: false, tapZones: 'edges' };

export function normalizePageExtras(value: unknown): PageExtras {
  const v = value && typeof value === 'object' ? value as Partial<Record<keyof PageExtras, unknown>> : {};
  return {
    runningHead: v.runningHead === true,
    clock: v.clock === true,
    battery: v.battery === true,
    tapZones: normalizeTapPreset(v.tapZones),
  };
}

/** `14:05` in the reader's locale, 24 or 12 hours as the locale writes them. */
export function clockText(at: Date, locale?: string): string {
  return at.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}

/** `84%`, or null when the platform gives no battery level. */
export function batteryText(level: number | null | undefined): string | null {
  if (typeof level !== 'number' || !Number.isFinite(level)) return null;
  return Math.round(Math.min(1, Math.max(0, level)) * 100) + '%';
}

const KEY = 'minima.page-extras.v1';
export function loadPageExtras(): PageExtras {
  try { return normalizePageExtras(JSON.parse(localStorage.getItem(KEY) ?? 'null')); }
  catch { return { ...DEFAULT_PAGE_EXTRAS }; }
}
export function savePageExtras(value: PageExtras): void {
  localStorage.setItem(KEY, JSON.stringify(normalizePageExtras(value)));
}
