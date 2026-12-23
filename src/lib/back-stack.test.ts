// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { settingsBack, topLibraryLayer, type LibraryLayers, type SettingsBack, type SettingsBackState } from './back-stack';

const ORDER = ['settings', 'clearConfirmation', 'viewSheet', 'inner', 'seriesFolder', 'syncPanel'] as const;
const IDS = ['settings', 'clear-confirmation', 'view-sheet', 'inner', 'series-folder', 'sync-panel'] as const;

function layers(on: readonly number[]): LibraryLayers {
  const has = (i: number) => on.includes(i);
  return { settings: has(0), clearConfirmation: has(1), viewSheet: has(2), inner: has(3), seriesFolder: has(4), syncPanel: has(5) };
}

describe('topLibraryLayer (spec 4.4)', () => {
  it('is null when no layer is open', () => {
    expect(topLibraryLayer(layers([]))).toBeNull();
  });
  it.each(IDS.map((id, i) => [id, i] as const))('returns %s when it is the only layer', (id, i) => {
    expect(topLibraryLayer(layers([i]))).toBe(id);
  });
  it('returns settings when all are open', () => {
    expect(topLibraryLayer(layers([0, 1, 2, 3, 4, 5]))).toBe('settings');
  });
  it('walks down the stack as layers close in order', () => {
    const seen: (string | null)[] = [];
    for (let from = 1; from <= 6; from++) seen.push(topLibraryLayer(layers([0, 1, 2, 3, 4, 5].slice(from))));
    expect(seen).toEqual(['clear-confirmation', 'view-sheet', 'inner', 'series-folder', 'sync-panel', null]);
  });
  it('is the first true field for every one of the 64 combinations', () => {
    for (let mask = 0; mask < 64; mask++) {
      const on = ORDER.map((_, i) => i).filter(i => mask & (1 << i));
      expect(topLibraryLayer(layers(on))).toBe(on.length ? IDS[on[0]] : null);
    }
  });
  it('does not mutate a frozen input and is repeatable', () => {
    const input = Object.freeze(layers([2, 4]));
    expect(topLibraryLayer(input)).toBe('view-sheet');
    expect(topLibraryLayer(input)).toBe('view-sheet');
  });
});

describe('settingsBack (spec 4.4)', () => {
  const cases: [SettingsBackState, SettingsBack][] = [];
  for (const level of ['page', 'sync-setup'] as const) {
    for (const confirming of [false, true]) {
      for (const transition of [false, true]) {
        const expected: SettingsBack = confirming ? 'close-confirmation' : transition ? 'hold' : level === 'sync-setup' ? 'sync-setup' : 'leave';
        cases.push([{ level, confirming, transition }, expected]);
      }
    }
  }
  it.each(cases)('%j -> %s', (state, expected) => {
    expect(settingsBack(state)).toBe(expected);
  });

  it('drives the Android Back sequence of FR-33', () => {
    let state: SettingsBackState = { level: 'sync-setup', confirming: true, transition: false };
    let open = true;
    const results: (SettingsBack | null)[] = [];
    for (let press = 0; press < 5; press++) {
      if (!open) { results.push(null); continue; }
      const action = settingsBack(state);
      results.push(action);
      if (action === 'close-confirmation') state = { ...state, confirming: false };
      else if (action === 'sync-setup') state = { ...state, level: 'page' };
      else if (action === 'leave') open = false;
    }
    expect(results).toEqual(['close-confirmation', 'sync-setup', 'leave', null, null]);
  });
});
