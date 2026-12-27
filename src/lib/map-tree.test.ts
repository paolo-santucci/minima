// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { mapTree, type MapNode, type MapSource } from './map-tree';
import type { Highlight, TocItem } from './model';

const highlight = (id: string, chapter: string, section = 0, extra: Partial<Highlight> = {}): Highlight =>
  ({ id, cfi: 'x', section, chapter, offset: 0, text: 'Passage ' + id, note: '', createdAt: '2026-12-25', ...extra });
const toc: TocItem[] = [
  { label: 'One', href: '1' },
  { label: 'Two', href: '2', subitems: [{ label: 'Part', href: '3' }] },
  { label: 'Three', href: '4' },
];
const sections = new Map([['1', 1], ['2', 2], ['3', 3], ['4', 4]]);
const tree = (highlights: Highlight[], extra: Partial<MapSource> = {}) => mapTree({
  book: { id: 'a'.repeat(64), title: 'Emma', author: 'Jane Austen', filename: 'e.epub' }, author: 'Jane Austen',
  highlights, toc, sections, cover: '', ...extra,
});
const shape = (node: MapNode): unknown => node.children.length === 0 ? node.key : { [node.key]: node.children.map(shape) };

describe('the tree of a book map (OBS-012)', () => {
  it('holds every chapter, nested as in the contents, each with its highlights in reading order', () => {
    const root = tree([highlight('b', 'Part', 3), highlight('a2', 'One', 1, { offset: 9 }), highlight('a1', 'One', 1)]);
    expect(root.children.map(shape)).toEqual([{ 1: ['a1', 'a2'] }, { 2: [{ 3: ['b'] }] }, '4']);
  });

  it('is the book and its chapters without highlights', () => {
    expect(tree([]).children.map(shape)).toEqual(['1', { 2: ['3'] }, '4']);
    expect(tree([]).text).toBe('# Emma\n\nJane Austen');
  });

  it('is the book alone without contents or highlights', () => {
    expect(tree([], { toc: [] }).children).toEqual([]);
  });

  it('leaves out an entry without a title that would be an empty card', () => {
    expect(tree([], { toc: [{ label: ' ', href: '0' }, ...toc] }).children.map(shape)).toEqual(['1', { 2: ['3'] }, '4']);
  });

  it('tells chapters with the same title apart by their section', () => {
    const parts: TocItem[] = [
      { label: 'Part I', href: '1', subitems: [{ label: 'Chapter 1', href: '2' }] },
      { label: 'Part II', href: '3', subitems: [{ label: 'Chapter 1', href: '4' }] },
    ];
    expect(tree([highlight('x', 'Chapter 1', 5), highlight('y', 'Chapter 1', 2)], { toc: parts }).children.map(shape))
      .toEqual([{ 1: [{ 2: ['y'] }] }, { 3: [{ 4: ['x'] }] }]);
  });

  it('gives entries with one href keys of their own, whichever have highlights', () => {
    const shared: TocItem[] = [{ label: 'Part', href: '1', subitems: [{ label: 'Chapter', href: '1' }] }];
    expect(tree([highlight('x', 'Chapter')], { toc: shared }).children.map(shape)).toEqual([{ 1: [{ '1 (2)': ['x'] }] }]);
  });

  it('keeps a highlight whose chapter is not in the contents', () => {
    expect(tree([highlight('x', 'Preface'), highlight('y', '')]).children.map(shape))
      .toEqual(['1', { 2: ['3'] }, '4', { 'title Preface': ['x'] }, 'y']);
  });

  it('writes the passage in italics, the note and the origin, without live syntax from the book', () => {
    const [chapter] = tree([highlight('x', 'One', 1, { text: ' A *star*\n[[link]] #tag ', note: 'Mine: **bold**\n' })]).children;
    expect(chapter.text).toBe('**One**');
    expect(chapter.children[0].text).toBe('*A \\*star\\* \\[\\[link\\]\\] \\#tag*\n\nMine: **bold**\n\nminima');
  });

  it('embeds the cover, also from a path a wikilink cannot hold', () => {
    expect(tree([], { cover: 'Covers/Emma.jpg' }).text).toBe('![[Covers/Emma.jpg]]\n\n# Emma\n\nJane Austen');
    expect(tree([], { cover: 'Covers/C# [2].jpg' }).text).toMatch(/^!\[\]\(<Covers\/C%23%20%5B2%5D\.jpg>\)/);
  });

  it('makes a longer passage a taller card', () => {
    const [chapter] = tree([highlight('a', 'One', 1), highlight('b', 'One', 1, { text: 'word '.repeat(200) })]).children;
    expect(chapter.children[1].height).toBeGreaterThan(chapter.children[0].height * 3);
    expect(chapter.children.map(child => child.width)).toEqual([400, 400]);
  });
});
