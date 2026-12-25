// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { bookMapRows, chapterPosition, mapPages, mapSummary, type MapRow } from './book-map';
import type { Highlight, TocItem } from './model';

const toc: TocItem[] = [
  { label: 'One', href: 'one.xhtml' },
  { label: 'Two', href: 'two.xhtml', subitems: [{ label: 'Two, part', href: 'two.xhtml#part' }] },
  { label: 'Three', href: 'three.xhtml' },
];
const highlight = (id: string, chapter: string): Highlight =>
  ({ id, cfi: 'epubcfi(/6/' + id + ')', section: 0, chapter, offset: 0, text: 'Passage ' + id, note: '', createdAt: '2026-12-18T00:00:00Z' });

const shape = (rows: MapRow[]) => rows.map(row => row.kind === 'chapter' ? row.state + ':' + row.label : 'quote:' + row.highlight.id);

describe('book map rows (bible §6.3)', () => {
  it('lists every chapter in order with read, current and unread states, and highlights under their chapter', () => {
    const rows = bookMapRows(toc, [highlight('b', 'Three'), highlight('a', 'One')], 'two.xhtml', 'everything');
    expect(shape(rows)).toEqual(['read:One', 'quote:a', 'current:Two', 'unread:Two, part', 'unread:Three', 'quote:b']);
  });

  it('marks the sub-chapter as current when the reader is in it', () => {
    const rows = bookMapRows(toc, [], 'two.xhtml#part', 'chapters');
    expect(shape(rows)).toEqual(['read:One', 'read:Two', 'current:Two, part', 'unread:Three']);
  });

  it('Chapters leaves the highlights out', () => {
    expect(shape(bookMapRows(toc, [highlight('a', 'One')], 'one.xhtml', 'chapters'))).toEqual(['current:One', 'unread:Two', 'unread:Two, part', 'unread:Three']);
  });

  it('Highlights keeps only the chapters that have highlights', () => {
    const rows = bookMapRows(toc, [highlight('a', 'One'), highlight('b', 'Three'), highlight('c', 'One')], 'two.xhtml', 'highlights');
    expect(shape(rows)).toEqual(['read:One', 'quote:a', 'quote:c', 'unread:Three', 'quote:b']);
  });

  it('keeps highlights whose chapter is not in the contents, at the end under their own heading', () => {
    const rows = bookMapRows(toc, [highlight('x', 'Preface')], null, 'highlights');
    expect(shape(rows)).toEqual(['unread:Preface', 'quote:x']);
    expect(rows[0]).toMatchObject({ kind: 'chapter', href: null });
  });

  it('gives a chapter its first words, except with Highlights', () => {
    const openings = new Map([['one.xhtml', 'It is a truth…']]);
    const opening = (filter: 'everything' | 'chapters' | 'highlights') =>
      bookMapRows(toc, [highlight('a', 'One')], null, filter, openings).map(row => row.kind === 'chapter' ? row.opening : null);
    expect(opening('chapters')).toEqual(['It is a truth…', undefined, undefined, undefined]);
    expect(opening('everything')[0]).toBe('It is a truth…');
    expect(opening('highlights')).toEqual([undefined, null]);
  });

  it('with no position every chapter is unread', () => {
    expect(shape(bookMapRows(toc, [], null, 'chapters')).every(row => row.startsWith('unread:'))).toBe(true);
  });
});

describe('book map summary line', () => {
  it('names the chapter position, the share read and the highlights', () => {
    expect(mapSummary(toc, 'two.xhtml', 0.043, 3)).toBe('Chapter 2 of 4 · 4% read · 3 highlights');
    expect(mapSummary(toc, null, 0, 1)).toBe('0% read · 1 highlight');
    expect(mapSummary([], null, 1, 0)).toBe('100% read · No highlights');
  });
});

describe('chapter position in the contents', () => {
  it('counts every entry of the contents, nested ones included', () => {
    expect(chapterPosition(toc, 'two.xhtml#part')).toBe('Chapter 3 of 4');
    expect(chapterPosition(toc, 'missing.xhtml')).toBeNull();
    expect(chapterPosition(toc, null)).toBeNull();
  });
});

describe('e-ink pages of the map (bible §8.2)', () => {
  it('ends every page on a whole item', () => {
    expect(mapPages([40, 40, 40, 40, 40], 100)).toEqual([0, 2, 4]);
  });
  it('gives an item taller than the page a page of its own', () => {
    expect(mapPages([30, 150, 30], 100)).toEqual([0, 1, 2]);
  });
  it('has one page for an empty list or no room to measure', () => {
    expect(mapPages([], 100)).toEqual([0]);
    expect(mapPages([40, 40], 0)).toEqual([0]);
  });
});
