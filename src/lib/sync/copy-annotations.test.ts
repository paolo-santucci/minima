/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { copyAnnotations } from './copy-annotations';
import { appendChange, emptyJournal, type Change } from './journal';

const book = 'a'.repeat(64);
const other = 'b'.repeat(64);
const uuid = (serial: number) => '00000000-0000-4000-8000-' + String(serial).padStart(12, '0');
const highlight = (serial: number, note = '') => ({
  id: uuid(serial), cfi: 'epubcfi(/6/2!/4/2)', section: 0, chapter: 'One', offset: 0, text: 'passage', note, createdAt: '2026-01-01',
});
const marked = (serial: number, bookId = book, note = ''): Change =>
  ({ kind: 'highlight', bookId, highlightId: uuid(serial), value: highlight(serial, note) });
const progress = (device: number, cfi: string | null, readAt: string, fraction: number | null = null): Change =>
  ({ kind: 'progress', bookId: book, deviceId: uuid(device), value: { cfi, wordsPerMinute: 225, readAt, fraction } });
/** Appends each change with the ids of the operations it saw. */
const journalOf = (...changes: [Change, number[]?][]) => changes.reduce(
  (journal, [change, parents = []], index) => appendChange(journal, change, uuid(100 + index), parents.map(at => uuid(100 + at))), emptyJournal());

describe('copyAnnotations', () => {
  it('holds nothing for a book nobody opened', () => {
    expect(copyAnnotations(journalOf([marked(1, other)]), book)).toEqual({ highlights: [], conflicted: false, position: null, finished: false });
  });

  it('collects the live highlights of this book alone', () => {
    const journal = journalOf([marked(1)], [marked(2)], [marked(3, other)], [{ kind: 'highlight', bookId: book, highlightId: uuid(2), value: null }, [1]]);
    expect(copyAnnotations(journal, book)).toMatchObject({ highlights: [highlight(1)], conflicted: false });
  });

  it('reports a highlight with two versions, a deletion included', () => {
    expect(copyAnnotations(journalOf([marked(1)], [marked(1, book, 'x'), [0]], [marked(1, book, 'y'), [0]]), book).conflicted).toBe(true);
    expect(copyAnnotations(journalOf([marked(1)], [marked(1, book, 'x'), [0]],
      [{ kind: 'highlight', bookId: book, highlightId: uuid(1), value: null }, [0]]), book).conflicted).toBe(true);
  });

  it('takes the position left last, whichever device left it', () => {
    const journal = journalOf([progress(1, 'epubcfi(/6/2)', '2026-01-02', 0.1)], [progress(2, 'epubcfi(/6/8)', '2026-01-05', 0.4)], [progress(3, null, '2026-01-09')]);
    expect(copyAnnotations(journal, book).position).toEqual({ cfi: 'epubcfi(/6/8)', fraction: 0.4 });
  });

  it('knows a finished book', () => {
    expect(copyAnnotations(journalOf([{ kind: 'finished', bookId: book, value: { finishedAt: '2026-01-01' } }]), book).finished).toBe(true);
  });
});
