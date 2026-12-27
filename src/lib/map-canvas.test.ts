// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { mergeCanvas, readCanvas } from './map-canvas';
import { mapTree } from './map-tree';
import type { Highlight } from './model';

const ID = 'a'.repeat(64);
const highlight = (id: string, chapter: string, note = ''): Highlight =>
  ({ id, cfi: 'x', section: 0, chapter, offset: 0, text: 'Passage ' + id, note, createdAt: '2026-12-25' });
const tree = (highlights: Highlight[]) => mapTree({
  book: { id: ID, title: 'Emma', author: 'Jane Austen', filename: 'e.epub' }, author: 'Jane Austen', highlights,
  toc: [{ label: 'One', href: 'one' }, { label: 'Two', href: 'two' }], sections: new Map(), cover: '',
});
const a = highlight('a', 'One');
const b = highlight('b', 'Two');
const NONE = { added: 0, updated: 0, kept: 0, removed: 0 };

type Json = Record<string, any>;
const first = async (highlights: Highlight[]): Promise<Json> => JSON.parse((await mergeCanvas(tree(highlights), null)).content);
/** Exports `highlights` again over `canvas`, as the vault would hold it. */
async function again(canvas: Json, highlights: Highlight[]) {
  const { content, changes } = await mergeCanvas(tree(highlights), readCanvas(JSON.stringify(canvas), ID)!);
  return { canvas: JSON.parse(content) as Json, changes };
}
const nodeOf = (canvas: Json, name: string): Json => canvas.nodes.find((node: Json) => node.id.startsWith(`minima:${name}:`));

describe('a new canvas (OBS-012)', () => {
  it('holds a text card for each part of the map and an edge from parent to child', async () => {
    const canvas = await first([a, b]);
    expect(canvas.nodes.map((node: Json) => node.id.replace(/:[0-9a-f]{16}$/, ''))).toEqual(
      [`minima:book:${ID}`, 'minima:toc:one', 'minima:hl:a', 'minima:toc:two', 'minima:hl:b']);
    for (const node of canvas.nodes) {
      expect(Object.keys(node).sort()).toEqual(['height', 'id', 'text', 'type', 'width', 'x', 'y']);
      expect(node.type).toBe('text');
    }
    expect(canvas.edges).toHaveLength(4);
    expect(canvas.edges[0]).toEqual({
      id: 'minima:edge:toc:one', fromNode: canvas.nodes[0].id, toNode: canvas.nodes[1].id, fromSide: 'top', toSide: 'bottom', toEnd: 'none',
    });
    const ids = [...canvas.nodes, ...canvas.edges].map((element: Json) => element.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('is the same for the same map', async () => {
    expect((await mergeCanvas(tree([a, b]), null)).content).toBe((await mergeCanvas(tree([a, b]), null)).content);
  });
});

describe('a canvas exported again (OBS-013)', () => {
  it('changes nothing when nothing changed', async () => {
    const canvas = await first([a, b]);
    const result = await again(canvas, [a, b]);
    expect(result).toEqual({ canvas, changes: NONE });
  });

  it('updates an unedited card where the reader put it, and its edges follow', async () => {
    const canvas = await first([a]);
    const card = nodeOf(canvas, 'hl:a');
    Object.assign(card, { x: 5000, y: 6000, width: 700, height: 90, color: '4' });
    canvas.edges.push({ id: 'mine', fromNode: card.id, toNode: canvas.nodes[0].id, label: 'see' });
    const result = await again(canvas, [highlight('a', 'One', 'A new note')]);
    const updated = nodeOf(result.canvas, 'hl:a');
    expect(updated).toMatchObject({ x: 5000, y: 6000, width: 700, height: 90, color: '4', text: expect.stringContaining('A new note') });
    expect(updated.id).not.toBe(card.id);
    expect(result.canvas.edges.find((edge: Json) => edge.id === 'mine')).toMatchObject({ fromNode: updated.id, label: 'see' });
    expect(result.canvas.edges.find((edge: Json) => edge.id === 'minima:edge:hl:a').toNode).toBe(updated.id);
    expect(result.changes).toEqual({ ...NONE, updated: 1 });
    expect((await again(result.canvas, [highlight('a', 'One', 'A new note')])).changes).toEqual(NONE);
  });

  it('never touches an edited card, also when its highlight changed or is gone', async () => {
    const canvas = await first([a, b]);
    const card = nodeOf(canvas, 'hl:a');
    card.text = 'My own words';
    for (const highlights of [[highlight('a', 'One', 'new'), b], [b]]) {
      const result = await again(canvas, highlights);
      expect(nodeOf(result.canvas, 'hl:a')).toEqual(card);
      expect(result.changes.kept).toBe(1);
    }
  });

  it('removes a highlight’s card with the edges that touch it, and keeps its chapter', async () => {
    const canvas = await first([a, b]);
    canvas.nodes.push({ id: 'note', type: 'text', text: 'mine', x: 0, y: 9000, width: 10, height: 10 });
    canvas.edges.push({ id: 'mine', fromNode: 'note', toNode: nodeOf(canvas, 'hl:b').id });
    const result = await again(canvas, [a]);
    expect(result.changes).toEqual({ ...NONE, removed: 1 });
    expect(result.canvas.nodes.map((node: Json) => node.text)).toEqual(expect.arrayContaining(['mine']));
    expect(result.canvas.nodes).toHaveLength(5);
    expect(result.canvas.edges.map((edge: Json) => edge.id)).toEqual(['minima:edge:toc:one', 'minima:edge:toc:two', 'minima:edge:hl:a']);
  });

  it('adds the chapters a map of an earlier version left out, and moves nothing', async () => {
    const canvas = await first([a]);
    const two = nodeOf(canvas, 'toc:two').id;
    const earlier = {
      nodes: canvas.nodes.filter((node: Json) => node.id !== two), edges: canvas.edges.filter((edge: Json) => edge.toNode !== two),
    };
    const result = await again(earlier, [a]);
    expect(result.changes).toEqual({ ...NONE, added: 1 });
    expect(result.canvas.nodes.slice(0, 3)).toEqual(earlier.nodes);
    expect(result.canvas.edges.at(-1)).toMatchObject({ id: 'minima:edge:toc:two', fromNode: canvas.nodes[0].id, toNode: two });
  });

  it('adds new highlights beside their chapter and keeps the rest of the canvas', async () => {
    const canvas = await first([a]);
    const mine = { id: 'mine', type: 'group', label: 'Mine', x: -9000, y: 0, width: 50, height: 50, custom: { deep: [1, null] } };
    Object.assign(canvas, { metadata: { version: '1.0' } });
    canvas.nodes.unshift(mine);
    canvas.edges.shift(); // the reader deleted the line to the first chapter
    const result = await again(canvas, [a, b]);
    expect(result.changes).toEqual({ ...NONE, added: 1 });
    expect(result.canvas.metadata).toEqual({ version: '1.0' });
    expect(result.canvas.nodes.slice(0, 5)).toEqual(canvas.nodes);
    expect(result.canvas.edges.map((edge: Json) => edge.id)).toEqual(['minima:edge:toc:two', 'minima:edge:hl:a', 'minima:edge:hl:b']);
  });

  it('survives damaged positions', async () => {
    const canvas = await first([a]);
    Object.assign(nodeOf(canvas, 'toc:one'), { x: 1e300, y: 'left' });
    expect((await again(canvas, [a, b])).changes.added).toBe(1);
  });

  it('refuses what is not this book’s map alone', async () => {
    const canvas = await first([a]);
    const other = { id: `minima:book:${'b'.repeat(64)}:0123456789abcdef`, type: 'text', text: '' };
    for (const content of ['', 'null', '[]', '{}', '{"nodes":{}}', '{"nodes":[1]}', JSON.stringify({ ...canvas, edges: 'x' }),
      JSON.stringify({ nodes: [other] }), JSON.stringify({ nodes: [...canvas.nodes, other] })]) {
      expect(readCanvas(content, ID)).toBeNull();
    }
  });
});
