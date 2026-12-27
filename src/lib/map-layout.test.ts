// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { layOut, sidesBetween, type Rect } from './map-layout';
import type { MapNode } from './map-tree';

const card = (key: string): MapNode => ({ kind: 'hl', key, text: key, width: 400, height: 120 + key.length * 30, children: [] });
const chapter = (key: string, children: MapNode[]): MapNode => ({ kind: 'toc', key, text: key, width: 260, height: 68, children });
const book = (children: MapNode[]): MapNode => ({ kind: 'book', key: 'b', text: 'b', width: 400, height: 700, children });
const cards = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => card(prefix + index));
const overlap = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const overlaps = (rects: Rect[]) => rects.flatMap((a, index) => rects.slice(index + 1).filter(b => overlap(a, b))).length;
const fresh = (root: MapNode) => layOut(root, () => null, []);
const centre = (rect: Rect) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });

describe('the radial layout (OBS-012)', () => {
  it.each([
    ['one chapter', book([chapter('one', cards('a', 1))])],
    ['five even chapters', book(['a', 'b', 'c', 'd', 'e'].map(key => chapter(key, cards(key, 2))))],
    ['uneven chapters', book([chapter('a', cards('a', 150)), chapter('b', cards('b', 1)), chapter('c', cards('c', 1))])],
    ['many chapters', book(Array.from({ length: 80 }, (_, index) => chapter('c' + index, cards(`c${index}-`, index % 4 + 1))))],
    ['nested chapters', book([chapter('p', [...cards('p', 3), chapter('p1', [...cards('q', 4), chapter('p2', cards('r', 5))])]), card('loose')])],
    ['chapters without highlights', book(Array.from({ length: 40 }, (_, index) => chapter('c' + index, [])))],
    ['parts without highlights beside a full chapter', book([
      chapter('full', cards('f', 60)), ...['p', 'q', 'r'].map(key => chapter(key, Array.from({ length: 12 }, (_, index) => chapter(key + index, [])))),
    ])],
  ])('overlaps nothing and repeats itself: %s', (_label, root) => {
    const rects = [...fresh(root).values()];
    expect(overlaps(rects)).toBe(0);
    expect(rects.every(rect => Number.isInteger(rect.x) && Number.isInteger(rect.y))).toBe(true);
    expect([...fresh(root).values()]).toEqual(rects);
  });

  it('starts at 12 o’clock and goes clockwise, with each highlight outside its chapter', () => {
    const chapters = ['n', 'e', 's', 'w'].map(key => chapter(key, cards(key, 1)));
    const rects = fresh(book(chapters));
    const [north, east, south, west] = chapters.map(node => centre(rects.get(node)!));
    expect(Math.abs(north.x)).toBeLessThan(2);
    expect(north.y).toBeLessThan(0);
    expect(east.x).toBeGreaterThan(0);
    expect(south.y).toBeGreaterThan(0);
    expect(west.x).toBeLessThan(0);
    expect(centre(rects.get(chapters[0].children[0])!).y).toBeLessThan(north.y);
    expect(centre(rects.get(chapters[1].children[0])!).x).toBeGreaterThan(east.x);
  });

  it('gives a chapter without highlights a direction of its own', () => {
    const chapters = ['n', 'e', 's', 'w'].map(key => chapter(key, []));
    const rects = fresh(book(chapters));
    const [north, east, south, west] = chapters.map(node => centre(rects.get(node)!));
    expect(north.y).toBeLessThan(0);
    expect(east.x).toBeGreaterThan(0);
    expect(south.y).toBeGreaterThan(0);
    expect(west.x).toBeLessThan(0);
  });

  it('keeps a lone chapter’s highlights on its side of the book', () => {
    const only = chapter('one', cards('a', 8));
    const rects = fresh(book([only]));
    for (const child of only.children) expect(centre(rects.get(child)!).y).toBeLessThan(0);
  });

  it('puts a new highlight beside a chapter the reader moved, around what is there', () => {
    const child = card('new');
    const moved = chapter('one', [child]);
    const root = book([moved]);
    const kept = new Map<MapNode, Rect>([
      [root, { x: 1000, y: 1000, width: 400, height: 700 }], [moved, { x: 3000, y: 1316, width: 260, height: 68 }],
    ]);
    const note = { x: 3400, y: 1200, width: 500, height: 300 };
    const rects = layOut(root, node => kept.get(node) ?? null, [...kept.values(), note]);
    expect(rects.get(moved)).toBe(kept.get(moved));
    expect(rects.get(child)!.x).toBeGreaterThan(note.x + note.width);
    expect(overlaps([...rects.values(), note])).toBe(0);
  });

  it('leaves each card on the side that faces the other', () => {
    const at = (x: number, y: number) => ({ x, y, width: 10, height: 10 });
    expect(sidesBetween(at(0, 0), at(90, 20))).toEqual({ fromSide: 'right', toSide: 'left' });
    expect(sidesBetween(at(0, 0), at(-90, 20))).toEqual({ fromSide: 'left', toSide: 'right' });
    expect(sidesBetween(at(0, 0), at(5, 90))).toEqual({ fromSide: 'bottom', toSide: 'top' });
    expect(sidesBetween(at(0, 0), at(5, -90))).toEqual({ fromSide: 'top', toSide: 'bottom' });
  });
});
