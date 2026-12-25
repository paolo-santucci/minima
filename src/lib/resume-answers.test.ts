/* SPDX-License-Identifier: MPL-2.0 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { answeredPositions, rememberAnswer, RESUME_ANSWERS_KEY } from './resume-answers';

const book = (index: number) => index.toString(16).padStart(64, '0');
const operation = (index: number) => '00000000-0000-4000-8000-' + String(index).padStart(12, '0');

describe('answered reading positions', () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } });
  });

  it('remembers the positions shown for one book and leaves the others open', () => {
    rememberAnswer(book(1), [operation(1), operation(2)]);
    expect(answeredPositions(book(1))).toEqual(new Set([operation(1), operation(2)]));
    expect(answeredPositions(book(2))).toEqual(new Set());
  });

  it('replaces the earlier answer of a book: the review always lists every current position', () => {
    rememberAnswer(book(1), [operation(1)]);
    rememberAnswer(book(1), [operation(2)]);
    expect(answeredPositions(book(1))).toEqual(new Set([operation(2)]));
  });

  it('keeps the newest 500 books', () => {
    for (let index = 0; index <= 500; index += 1) rememberAnswer(book(index), [operation(index)]);
    expect(answeredPositions(book(0)).size).toBe(0);
    expect(answeredPositions(book(1)).size).toBe(1);
    expect(answeredPositions(book(500)).size).toBe(1);
  });

  it.each(['nope', '[]', '{}', '[["x",3]]', '[null]', '[["' + book(1) + '",[1,null]]]'])('reads damaged storage as no answer: %s', stored => {
    store.set(RESUME_ANSWERS_KEY, stored);
    expect(answeredPositions(book(1))).toEqual(new Set());
  });

  it('never throws when storage refuses', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('off'); }, setItem: () => { throw new Error('full'); } });
    expect(answeredPositions(book(1))).toEqual(new Set());
    expect(() => rememberAnswer(book(1), [operation(1)])).not.toThrow();
  });
});
