// SPDX-License-Identifier: MPL-2.0
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  settingsBack,
  topLibraryLayer,
  type LibraryLayerId,
  type LibraryLayers,
  type SettingsBack,
  type SettingsBackState,
} from './back-stack';

const ORDER = ['settings', 'exportSheet', 'confirmation', 'bookActions', 'review', 'viewSheet', 'seriesFolder', 'syncPanel'] as const;
const IDS = ['settings', 'export', 'confirmation', 'book-actions', 'review', 'view-sheet', 'series-folder', 'sync-panel'] as const;
const ALL = (1 << ORDER.length) - 1;

function layersFromMask(mask: number): LibraryLayers {
  const on = (i: number) => (mask & (1 << i)) !== 0;
  return {
    settings: on(0),
    exportSheet: on(1),
    confirmation: on(2),
    bookActions: on(3),
    review: on(4),
    viewSheet: on(5),
    seriesFolder: on(6),
    syncPanel: on(7),
  };
}

function openCount(open: LibraryLayers): number {
  return ORDER.filter((name) => open[name]).length;
}

/** Clears only the layer the decision named, leaving every other boolean untouched. */
function closeLayer(open: LibraryLayers, id: LibraryLayerId): LibraryLayers {
  switch (id) {
    case 'settings': return { ...open, settings: false };
    case 'export': return { ...open, exportSheet: false };
    case 'confirmation': return { ...open, confirmation: false };
    case 'book-actions': return { ...open, bookActions: false };
    case 'review': return { ...open, review: false };
    case 'view-sheet': return { ...open, viewSheet: false };
    case 'series-folder': return { ...open, seriesFolder: false };
    case 'sync-panel': return { ...open, syncPanel: false };
  }
}

const SOURCE = readFileSync(join(__dirname, 'back-stack.ts'), 'utf8');

describe('topLibraryLayer (spec 5.1.5)', () => {
  it('is null when no layer is open', () => {
    expect(topLibraryLayer(layersFromMask(0))).toBeNull();
  });

  it.each(IDS.map((id, i) => [id, i] as const))('returns %s when it is the only layer', (id, i) => {
    expect(topLibraryLayer(layersFromMask(1 << i))).toBe(id);
  });

  it('returns settings when all layers are open', () => {
    expect(topLibraryLayer(layersFromMask(ALL))).toBe('settings');
  });

  it('closes exactly one layer per press in the fixed order', () => {
    const seen: (LibraryLayerId | null)[] = [];
    let open = layersFromMask(ALL);
    let count = openCount(open);
    while (count > 0) {
      const id = topLibraryLayer(open);
      expect(id).not.toBeNull();
      if (id === null) break;
      const next = closeLayer(open, id);
      expect(openCount(open) - openCount(next)).toBe(1);
      expect(ORDER.filter((name) => open[name] !== next[name])).toHaveLength(1);
      seen.push(id);
      open = next;
      count = openCount(open);
    }
    seen.push(topLibraryLayer(open));
    expect(seen).toEqual([...IDS, null]);
  });

  it('is the first true field for every one of the 256 combinations', () => {
    let checked = 0;
    for (let mask = 0; mask <= ALL; mask++) {
      const open = layersFromMask(mask);
      const first = mask === 0 ? null : IDS[ORDER.findIndex((_, i) => (mask & (1 << i)) !== 0)];
      expect(topLibraryLayer(open)).toBe(first);
      expect(topLibraryLayer(open) === null).toBe(openCount(open) === 0);
      checked++;
    }
    expect(checked).toBe(256);
  });

  it('never names a stale or two-layer answer for any open state', () => {
    for (let mask = 1; mask <= ALL; mask++) {
      const open = layersFromMask(mask);
      const id = topLibraryLayer(open);
      expect(id).not.toBeNull();
      expect(IDS).toContain(id);
      if (id === null) continue;
      const index = IDS.indexOf(id);
      expect(ORDER[index]).toBeDefined();
      expect(open[ORDER[index]]).toBe(true);
      const next = closeLayer(open, id);
      expect(ORDER.filter((name) => open[name] !== next[name])).toEqual([ORDER[index]]);
      expect(topLibraryLayer(next)).not.toBe(id);
    }
  });

  it('does not mutate a frozen input and is repeatable', () => {
    const input = Object.freeze(layersFromMask((1 << 3) | (1 << 5)));
    expect(topLibraryLayer(input)).toBe('book-actions');
    expect(topLibraryLayer(input)).toBe('book-actions');
  });

  it('uses only the explicit layer names and never queries the DOM', () => {
    expect(/\bclear-confirmation\b|clearConfirmation/.test(SOURCE)).toBe(false);
    expect(/\binner\b/.test(SOURCE)).toBe(false);
    expect(/dialog\[open\]/.test(SOURCE)).toBe(false);
    expect(/querySelector/.test(SOURCE)).toBe(false);
    expect(/\bdocument\b/.test(SOURCE)).toBe(false);
  });
});

describe('settingsBack (spec 5.1.5)', () => {
  const LEVELS = ['page', 'sync-setup', 'removed-books'] as const;
  const CONFIRMING = [null, 'disconnect'] as const;
  const cases: [SettingsBackState, SettingsBack][] = [];
  for (const level of LEVELS) {
    for (const confirming of CONFIRMING) {
      for (const transition of [false, true]) {
        for (const restoring of [false, true]) {
          const expected: SettingsBack =
            confirming !== null ? 'close-confirmation'
              : transition || restoring ? 'hold'
                : level === 'removed-books' ? 'removed-books'
                  : level === 'sync-setup' ? 'sync-setup'
                    : 'leave';
          cases.push([{ level, confirming, transition, restoring }, expected]);
        }
      }
    }
  }

  it('has all 24 combinations of level, confirming, transition and restoring', () => {
    expect(cases).toHaveLength(3 * 2 * 2 * 2);
  });

  it.each(cases)('%j -> %s', (state, expected) => {
    expect(settingsBack(state)).toBe(expected);
  });

  it('lets an open confirmation win over a transition or a pending Restore', () => {
    for (const level of LEVELS) {
      for (const transition of [false, true]) {
        for (const restoring of [false, true]) {
          expect(settingsBack({ level, confirming: 'disconnect', transition, restoring })).toBe('close-confirmation');
        }
      }
    }
  });

  it('does not mutate a frozen input and is repeatable', () => {
    const input = Object.freeze({ level: 'removed-books', confirming: null, transition: false, restoring: true } as const);
    expect(settingsBack(input)).toBe('hold');
    expect(settingsBack(input)).toBe('hold');
  });

  it('drives the Android Back sequence of FR-33 through every settings layer', () => {
    let state: SettingsBackState = { level: 'sync-setup', confirming: 'disconnect', transition: true, restoring: true };
    let open = true;
    const results: (SettingsBack | null)[] = [];
    for (let press = 0; press < 8; press++) {
      if (!open) { results.push(null); continue; }
      const action = settingsBack(state);
      results.push(action);
      if (action === 'close-confirmation') state = { ...state, confirming: null };
      else if (action === 'hold') state = state.transition ? { ...state, transition: false } : { ...state, restoring: false };
      else if (action === 'sync-setup' || action === 'removed-books') state = { ...state, level: 'page' };
      else if (action === 'leave') open = false;
    }
    expect(results).toEqual(['close-confirmation', 'hold', 'hold', 'sync-setup', 'leave', null, null, null]);
  });

  it('holds while a Restore is pending and then returns the removed-books layer', () => {
    let state: SettingsBackState = { level: 'removed-books', confirming: null, transition: false, restoring: true };
    const results: SettingsBack[] = [settingsBack(state)];
    state = { ...state, restoring: false };
    results.push(settingsBack(state));
    state = { ...state, level: 'page' };
    results.push(settingsBack(state));
    expect(results).toEqual(['hold', 'removed-books', 'leave']);
  });
});
