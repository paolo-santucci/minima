// SPDX-License-Identifier: MPL-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PAGE_EXTRAS, batteryText, clockText, loadPageExtras, normalizePageExtras, savePageExtras, volumeKeysTurnPages } from './page-extras';

/** The node test environment has no Web Storage; a Map stands in for the device store. */
beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } });
});
afterEach(() => vi.unstubAllGlobals());

describe('page extras', () => {
  it('are all off by default, with Edges tap zones', () => {
    expect(DEFAULT_PAGE_EXTRAS).toEqual({ runningHead: false, clock: false, battery: false, tapZones: 'edges', volumeKeys: null });
    expect(normalizePageExtras(null)).toEqual(DEFAULT_PAGE_EXTRAS);
  });
  it('accept only true as on and only known presets', () => {
    expect(normalizePageExtras({ runningHead: 'yes', clock: true, battery: 1, tapZones: 'forward' }))
      .toEqual({ runningHead: false, clock: true, battery: false, tapZones: 'forward', volumeKeys: null });
  });
  it('let the volume keys turn pages by default in E-ink only, and keep an explicit choice everywhere', () => {
    expect(volumeKeysTurnPages(DEFAULT_PAGE_EXTRAS, 'eink')).toBe(true);
    expect(volumeKeysTurnPages(DEFAULT_PAGE_EXTRAS, 'eink-night')).toBe(true);
    expect(volumeKeysTurnPages(DEFAULT_PAGE_EXTRAS, 'paper')).toBe(false);
    expect(volumeKeysTurnPages(normalizePageExtras({ volumeKeys: true }), 'night')).toBe(true);
    expect(volumeKeysTurnPages(normalizePageExtras({ volumeKeys: false }), 'eink')).toBe(false);
    expect(normalizePageExtras({ volumeKeys: 'yes' }).volumeKeys).toBeNull();
  });
  it('round-trip through device storage and survive a broken value', () => {
    savePageExtras({ ...DEFAULT_PAGE_EXTRAS, clock: true });
    expect(loadPageExtras().clock).toBe(true);
    localStorage.setItem('minima.page-extras.v1', '{');
    expect(loadPageExtras()).toEqual(DEFAULT_PAGE_EXTRAS);
  });
  it('format the clock in the locale and the battery as a whole percentage', () => {
    expect(clockText(new Date(2026, 11, 18, 14, 5), 'it-IT')).toBe('14:05');
    expect(batteryText(0.837)).toBe('84%');
    expect(batteryText(undefined)).toBeNull();
  });
});
