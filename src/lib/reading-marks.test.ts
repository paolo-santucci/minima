// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { deriveBookMarks, finishedOf, journalMarks, spokenPercent, storedFraction, type JournalMarks, type LocalReading } from './reading-marks';
import { appendChange, emptyJournal, mergeJournals, type Change, type Journal, type Operation, type ProgressValue } from './sync/journal';

const book = 'a'.repeat(64);
const other = 'b'.repeat(64);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = '2026-12-08T10:00:00Z';
const finished = (bookId = book): Change => ({ kind: 'finished', bookId, value: { finishedAt: at } });
const unfinished = (bookId = book): Change => ({ kind: 'finished', bookId, value: null });
const progress = (device: number, readAt: string, fraction?: number, bookId = book): Change =>
  ({ kind: 'progress', bookId, deviceId: id(device), value: { cfi: null, wordsPerMinute: 225, readAt, fraction } });
const highlight = (n: number, live: boolean, bookId = book, note = ''): Change => ({
  kind: 'highlight', bookId, highlightId: id(n),
  value: live ? { id: id(n), cfi: 'c', section: 0, offset: 0, chapter: '', text: 't', note, createdAt: at } : null,
});
const journalOf = (...entries: [Change, number, number[]?][]): Journal => entries.reduce(
  (journal, [change, n, parents = []]) => appendChange(journal, change, id(n), parents.map(id)), emptyJournal());
const local = (over: Partial<LocalReading> = {}): LocalReading =>
  ({ bookId: book, positioned: true, fraction: null, highlights: 0, ...over });
const remote = (over: Partial<JournalMarks> = {}): JournalMarks =>
  ({ finished: new Map(), latestFraction: new Map(), annotations: new Map(), ...over });
const markOf = (reading: LocalReading[], journal = remote()) => deriveBookMarks(reading, journal).get(book)?.mark;

describe('storedFraction', () => {
  it.each([[0.123456, 0.123], [-1, 0], [7, 1], [0, 0], [1, 1]])('stores %s as %s', (raw, stored) => {
    expect(storedFraction(raw)).toBe(stored);
  });
  it.each([NaN, Infinity, -Infinity, undefined])('drops %s', raw => {
    expect(storedFraction(raw)).toBeUndefined();
  });
});

describe('spokenPercent', () => {
  it.each([[0.001, 1], [0.004, 1], [0.42, 42], [0.999, 99], [1, 99]])('speaks %s as %s', (fraction, percent) => {
    expect(spokenPercent(fraction)).toBe(percent);
  });
});

describe('finishedOf and journalMarks', () => {
  it('is not finished without a head', () => {
    expect(finishedOf(emptyJournal(), book)).toEqual({ finished: false, heads: [] });
    expect(journalMarks(emptyJournal()).finished.size).toBe(0);
  });
  it('is not finished with a lone tombstone', () => {
    expect(finishedOf(journalOf([unfinished(), 1]), book)).toEqual({ finished: false, heads: [id(1)] });
  });
  it('is finished when one head among several is non-null, in either merge order', () => {
    const marked = journalOf([finished(), 1]);
    const cleared = journalOf([unfinished(), 2]);
    for (const journal of [mergeJournals(marked, cleared), mergeJournals(cleared, marked)]) {
      expect(finishedOf(journal, book)).toEqual({ finished: true, heads: [id(1), id(2)] });
      expect(journalMarks(journal).finished.get(book)).toEqual({ finished: true, heads: [id(1), id(2)] });
    }
  });
  it('is not finished after a tombstone parented on all heads', () => {
    const journal = journalOf([finished(), 1], [finished(), 2], [unfinished(), 3, [1, 2]]);
    expect(finishedOf(journal, book)).toEqual({ finished: false, heads: [id(3)] });
  });
  it('reports each book on its own', () => {
    const journal = journalOf([finished(other), 1]);
    expect(finishedOf(journal, book).finished).toBe(false);
    expect([...journalMarks(journal).finished.keys()]).toEqual([other]);
  });
  it('counts each live highlight once, and those with a note', () => {
    const journal = journalOf([highlight(7, true, book, 'one'), 1], [highlight(7, true, book, 'two'), 2], [highlight(8, true, book, '  '), 3], [highlight(9, true, other), 4]);
    expect([...journalMarks(journal).annotations]).toEqual([[book, { highlights: 2, notes: 1 }], [other, { highlights: 1, notes: 0 }]]);
  });
  it('is annotated only with a live highlight head', () => {
    expect(journalMarks(journalOf([highlight(7, true), 1], [highlight(7, false), 2, [1]])).annotations.size).toBe(0);
    expect([...journalMarks(journalOf([highlight(7, true), 1], [highlight(7, false), 2])).annotations]).toEqual([[book, { highlights: 1, notes: 0 }]]);
  });
});

describe('journalMarks latest progress', () => {
  const latest = (journal: Journal) => journalMarks(journal).latestFraction.get(book);

  it('takes the newest readAt instant across UTC offsets', () => {
    const earlier: [Change, number] = [progress(50, '2026-12-08T11:00:00+02:00', 0.2), 1];
    const later: [Change, number] = [progress(51, '2026-12-08T10:00:00Z', 0.6), 2];
    expect(latest(journalOf(earlier, later))).toBe(0.6);
    expect(latest(journalOf(later, earlier))).toBe(0.6);
  });
  it('breaks equal instants by operation id, whatever the order', () => {
    const low: [Change, number] = [progress(50, '2026-12-08T12:00:00+02:00', 0.9), 1];
    const high: [Change, number] = [progress(51, at, 0.3), 2];
    expect(latest(journalOf(low, high))).toBe(0.3);
    expect(latest(journalOf(high, low))).toBe(0.3);
  });
  it.each([null, undefined])('gives no value when the newest head has fraction %s', fraction => {
    const journal = journalOf([progress(50, at, 0.4), 1], [progress(51, '2026-12-09T10:00:00Z', fraction ?? undefined), 2]);
    expect(latest(journal)).toBeNull();
  });
  it('ignores superseded and tombstone heads', () => {
    const tombstone = { kind: 'progress', bookId: book, deviceId: id(51), value: null as ProgressValue | null } satisfies Change;
    const journal = journalOf([progress(50, '2026-12-09T10:00:00Z', 0.8), 1], [progress(50, at, 0.1), 2, [1]], [tombstone, 3]);
    expect(latest(journal)).toBe(0.1);
  });
});

describe('deriveBookMarks', () => {
  const done = remote({ finished: new Map([[book, { finished: true, heads: [id(1)] }]]) });
  const elsewhere = remote({ latestFraction: new Map([[book, 0.7]]) });

  it('puts finished above any fraction', () => {
    expect(deriveBookMarks([local({ fraction: 0.8 })], done).get(book))
      .toEqual({ mark: { kind: 'finished' }, highlights: 0, notes: 0, finishedBasis: [id(1)] });
  });
  it('uses the local fraction, or none, for a book positioned here', () => {
    expect(markOf([local({ fraction: 0.2 })], elsewhere)).toEqual({ kind: 'progress', fraction: 0.2 });
    expect(markOf([local()], elsewhere)).toEqual({ kind: 'none' });
  });
  it('uses the remote fraction for a book not positioned here', () => {
    expect(markOf([local({ positioned: false })], elsewhere)).toEqual({ kind: 'progress', fraction: 0.7 });
    expect(markOf([], elsewhere)).toEqual({ kind: 'progress', fraction: 0.7 });
  });
  it('shows nothing for fraction 0 or an unknown remote one', () => {
    expect(markOf([local({ fraction: 0 })])).toEqual({ kind: 'none' });
    expect(markOf([], remote({ latestFraction: new Map([[book, null]]) }))).toEqual({ kind: 'none' });
  });
  it('is annotated by local or journal highlights', () => {
    expect(deriveBookMarks([local({ highlights: 1 })], remote()).get(book)?.highlights).toBe(1);
    expect(deriveBookMarks([local()], remote()).get(book)?.highlights).toBe(0);
  });
  it('keeps entries for books known only from the journal', () => {
    const marks = deriveBookMarks([], remote({
      finished: new Map([[book, { finished: false, heads: [id(1)] }]]),
      annotations: new Map([[other, { highlights: 2, notes: 1 }]]),
    }));
    expect(marks.get(book)).toEqual({ mark: { kind: 'none' }, highlights: 0, notes: 0, finishedBasis: [id(1)] });
    expect(marks.get(other)).toEqual({ mark: { kind: 'none' }, highlights: 2, notes: 1, finishedBasis: [] });
  });
  it('does not mutate its inputs', () => {
    const reading = [Object.freeze(local({ fraction: 0.5 }))];
    const journal = journalOf([finished(), 1], [progress(50, at, 0.4), 2], [highlight(7, true), 3]);
    const before = structuredClone(journal);
    const summary = journalMarks(journal);
    const copy = structuredClone(summary);
    deriveBookMarks(Object.freeze(reading), summary);
    expect(journal).toEqual(before);
    expect(summary).toEqual(copy);
  });
  it('gives an empty map for empty input', () => {
    expect(deriveBookMarks([], journalMarks(emptyJournal())).size).toBe(0);
  });
});

describe('a book that is not on this device (FR-31)', () => {
  it('takes the latest progress of any device, or the finished mark', () => {
    const journal = journalOf(
      [progress(1, '2026-12-01T00:00:00Z', 0.2), 1], [progress(2, '2026-12-02T00:00:00Z', 0.6), 2],
      [finished(other), 3],
    );
    const marks = deriveBookMarks([], journalMarks(journal));

    expect(marks.get(book)?.mark).toEqual({ kind: 'progress', fraction: 0.6 });
    expect(marks.get(other)?.mark).toEqual({ kind: 'finished' });
  });
});
