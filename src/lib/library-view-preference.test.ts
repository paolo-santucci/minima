/* SPDX-License-Identifier: MPL-2.0 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LIBRARY_VIEW, type LibraryView } from './library-view';
import {
  LIBRARY_VIEW_KEY, loadLibraryView, normalizeLibraryView, saveLibraryView,
} from './library-view-preference';

const everyView: LibraryView[] = (['author', 'year', 'title'] as const).flatMap(groupBy =>
  (['published', 'author', 'title'] as const).flatMap(sortBy =>
    [false, true].map(descending => ({ groupBy, sortBy, descending }))));

const stored = new Map<string, string>();
beforeEach(() => {
  stored.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('library view preference', () => {
  it.each(everyView)('round-trips %o under its versioned key', view => {
    saveLibraryView(view);

    expect(LIBRARY_VIEW_KEY).toBe('minima.library-view.v1');
    expect(stored.has(LIBRARY_VIEW_KEY)).toBe(true);
    expect(loadLibraryView()).toEqual(view);
  });

  it.each([null, undefined, [], 'title', 7])('gives the default for the non-object %o', value => {
    expect(normalizeLibraryView(value)).toEqual(DEFAULT_LIBRARY_VIEW);
  });

  it('keeps the valid fields next to an unknown groupBy', () => {
    expect(normalizeLibraryView({ groupBy: 'foo', sortBy: 'title', descending: true }))
      .toEqual({ groupBy: 'author', sortBy: 'title', descending: true });
  });

  it('keeps the valid fields next to an unknown sortBy', () => {
    expect(normalizeLibraryView({ groupBy: 'year', sortBy: 'foo', descending: true }))
      .toEqual({ groupBy: 'year', sortBy: 'published', descending: true });
  });

  it('takes false for a non-boolean descending', () => {
    expect(normalizeLibraryView({ groupBy: 'title', sortBy: 'author', descending: 'yes' }))
      .toEqual({ groupBy: 'title', sortBy: 'author', descending: false });
  });

  it('drops extra keys', () => {
    expect(normalizeLibraryView({ ...DEFAULT_LIBRARY_VIEW, extra: 1 })).toStrictEqual(DEFAULT_LIBRARY_VIEW);
  });

  it('gives the default when nothing is stored', () => {
    expect(loadLibraryView()).toEqual(DEFAULT_LIBRARY_VIEW);
  });

  it('gives the default for invalid JSON', () => {
    stored.set(LIBRARY_VIEW_KEY, '{');

    expect(loadLibraryView()).toEqual(DEFAULT_LIBRARY_VIEW);
  });

  it('gives the default when storage cannot be read', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('disabled'); } });

    expect(loadLibraryView()).toEqual(DEFAULT_LIBRARY_VIEW);
  });

  it('writes only the three normalised keys', () => {
    saveLibraryView({ ...DEFAULT_LIBRARY_VIEW, extra: 1 } as LibraryView);

    expect(JSON.parse(stored.get(LIBRARY_VIEW_KEY)!)).toStrictEqual(DEFAULT_LIBRARY_VIEW);
  });

  it('propagates a failed write', () => {
    const quota = new Error('quota');
    vi.stubGlobal('localStorage', { setItem: () => { throw quota; } });

    expect(() => saveLibraryView(DEFAULT_LIBRARY_VIEW)).toThrow(quota);
  });
});
