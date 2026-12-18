// SPDX-License-Identifier: MPL-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadLastRead, normalizeLastRead, saveLastRead } from './last-read';

const ID = 'a'.repeat(64);
beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } });
});
afterEach(() => vi.unstubAllGlobals());

describe('last read book', () => {
  it('keeps only a publication fingerprint and a bounded chapter title', () => {
    expect(normalizeLastRead({ id: ID, chapter: 'Uno' })).toEqual({ id: ID, chapter: 'Uno' });
    expect(normalizeLastRead({ id: '../x', chapter: 'Uno' })).toBeNull();
    expect(normalizeLastRead({ id: ID, chapter: 5 })).toEqual({ id: ID, chapter: '' });
    expect(normalizeLastRead({ id: ID, chapter: 'x'.repeat(500) })?.chapter).toHaveLength(200);
  });
  it('round-trips through device storage and ignores a broken value', () => {
    expect(loadLastRead()).toBeNull();
    saveLastRead({ id: ID, chapter: 'Two' });
    expect(loadLastRead()).toEqual({ id: ID, chapter: 'Two' });
    localStorage.setItem('minima.last-read.v1', '{');
    expect(loadLastRead()).toBeNull();
  });
});
