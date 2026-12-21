// SPDX-License-Identifier: MPL-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadLastRead, lastReadWhere, normalizeLastRead, saveLastRead, relocatedLastRead } from './last-read';

const ID = 'a'.repeat(64);
beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } });
});
afterEach(() => vi.unstubAllGlobals());

describe('last read book', () => {
  it('keeps only a publication fingerprint and a bounded chapter title', () => {
    expect(normalizeLastRead({ id: ID, chapter: 'Uno' })).toEqual({ id: ID, chapter: 'Uno', minutes: null });
    expect(normalizeLastRead({ id: '../x', chapter: 'Uno' })).toBeNull();
    expect(normalizeLastRead({ id: ID, chapter: 5 })).toEqual({ id: ID, chapter: '', minutes: null });
    expect(normalizeLastRead({ id: ID, chapter: 'x'.repeat(500) })?.chapter).toHaveLength(200);
  });
  it('round-trips through device storage and ignores a broken value', () => {
    expect(loadLastRead()).toBeNull();
    saveLastRead({ id: ID, chapter: 'Two', minutes: 12 });
    expect(loadLastRead()).toEqual({ id: ID, chapter: 'Two', minutes: 12 });
    localStorage.setItem('minima.last-read.v1', '{');
    expect(loadLastRead()).toBeNull();
  });
  it('keeps the minutes only when they are a plausible whole count', () => {
    for (const minutes of [-1, 1.5, Number.NaN, 'soon', 1e9, undefined]) {
      expect(normalizeLastRead({ id: ID, chapter: '', minutes })?.minutes).toBeNull();
    }
    expect(normalizeLastRead({ id: ID, chapter: '', minutes: 0 })?.minutes).toBe(0);
  });
  it('says the chapter and the time left, and leaves out what it does not know (bible §6.6)', () => {
    expect(lastReadWhere({ id: ID, chapter: 'Chapter 3', minutes: 12 })).toBe('Chapter 3 · 12 min left in chapter');
    expect(lastReadWhere({ id: ID, chapter: 'Chapter 3', minutes: 80 })).toBe('Chapter 3 · 1 h 20 min left in chapter');
    expect(lastReadWhere({ id: ID, chapter: 'Chapter 3', minutes: 0 })).toBe('Chapter 3 · End of chapter');
    expect(lastReadWhere({ id: ID, chapter: 'Chapter 3', minutes: null })).toBe('Chapter 3');
    expect(lastReadWhere({ id: ID, chapter: '', minutes: 5 })).toBe('5 min left in chapter');
    expect(lastReadWhere({ id: ID, chapter: '', minutes: null })).toBe('');
  });
});

describe('the card after a relocation', () => {
  const id = 'a'.repeat(64);
  it('keeps the estimate within a chapter', () => {
    expect(relocatedLastRead({ id, chapter: 'One', minutes: 12 }, id, 'One')).toEqual({ id, chapter: 'One', minutes: 12 });
  });
  it('drops the estimate of another chapter or another book', () => {
    expect(relocatedLastRead({ id, chapter: 'One', minutes: 12 }, id, 'Two').minutes).toBeNull();
    expect(relocatedLastRead({ id: 'b'.repeat(64), chapter: 'One', minutes: 12 }, id, 'One').minutes).toBeNull();
    expect(relocatedLastRead(null, id, 'One').minutes).toBeNull();
  });
});
