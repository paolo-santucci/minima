// SPDX-License-Identifier: MPL-2.0
/**
 * The book map as a JSON Canvas 1.0 file (spec OBS-012) and its update in place (OBS-013).
 *
 * The id of a card, `minima:<kind>:<key>:<h>`, holds the hash of the text minima gave it, so an
 * update can tell a card the reader edited, which it never touches, from one it may rewrite.
 * Whatever else is on the canvas is kept.
 */
import { layOut, sidesBetween, type Rect } from './map-layout';
import type { MapNode } from './map-tree';

/** A node or edge as read; fields this module does not know travel through it unchanged. */
type Element = Readonly<Record<string, unknown>>;
export interface Canvas { readonly nodes: readonly Element[]; readonly edges: readonly Element[]; readonly rest: Element }

export interface MapChanges {
  readonly added: number;
  readonly updated: number;
  /** Cards left alone because the reader edited them. */
  readonly kept: number;
  readonly removed: number;
}

const CARD_ID = /^minima:(book|toc|hl):(.+):([0-9a-f]{16})$/s;

async function hashOf(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest).subarray(0, 8), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** `kind:key`, which names a card whatever its text is. */
const nameOf = ({ kind, key }: MapNode): string => `${kind}:${key}`;

/** The minima card an element is: its name and the hash of its first text. Null for the reader's own. */
function cardOf(element: Element): { name: string; hash: string } | null {
  const id = typeof element.id === 'string' ? CARD_ID.exec(element.id) : null;
  return id && { name: `${id[1]}:${id[2]}`, hash: id[3] };
}

/** Far beyond any canvas; a number past it comes from a damaged file and would break the arithmetic. */
const FARTHEST = 1e9;

function rectOf({ x, y, width, height }: Element): Rect | null {
  const finite = (value: unknown): value is number => typeof value === 'number' && Math.abs(value) <= FARTHEST;
  return finite(x) && finite(y) && finite(width) && finite(height) ? { x, y, width, height } : null;
}

const isElement = (value: unknown): value is Element => typeof value === 'object' && value !== null && !Array.isArray(value);
const isList = (value: unknown): value is Element[] => Array.isArray(value) && value.every(isElement);

/**
 * Reads the map of one book. Null when the file is not a canvas or not this book's map; also when it
 * holds the map of another book too, whose cards could not be told from removed ones.
 */
export function readCanvas(content: string, bookId: string): Canvas | null {
  let parsed: unknown;
  try { parsed = JSON.parse(content); } catch { return null; }
  if (!isElement(parsed)) return null;
  const { nodes = [], edges = [], ...rest } = parsed;
  if (!isList(nodes) || !isList(edges)) return null;
  const books = new Set(nodes.map(node => cardOf(node)?.name).filter(name => name?.startsWith('book:')));
  return books.size === 1 && books.has('book:' + bookId) ? { nodes, edges, rest } : null;
}

const flatten = (node: MapNode): MapNode[] => [node, ...node.children.flatMap(flatten)];

/** Tab-indented, as Obsidian writes canvases. */
const write = ({ nodes, edges, rest }: Canvas): string => JSON.stringify({ nodes, edges, ...rest }, null, '\t') + '\n';

/** Updates `existing`, or makes a new canvas when it is null. Without a change the canvas need not be written. */
export async function mergeCanvas(root: MapNode, existing: Canvas | null): Promise<{ content: string; changes: MapChanges }> {
  const wanted = new Map(flatten(root).map(node => [nameOf(node), node]));
  /** The id on the canvas of every card that stays, by name. */
  const ids = new Map<string, string>();
  const placed = new Map<string, Rect>();
  const renamed = new Map<unknown, string>();
  const removed = new Set<unknown>();
  const nodes: Element[] = [];
  let updated = 0;
  let kept = 0;

  for (const element of existing?.nodes ?? []) {
    const card = cardOf(element);
    const repeated = card !== null && ids.has(card.name);
    if (!card || repeated) { nodes.push(element); continue; } // the reader's own, or a copy of a card
    const node = wanted.get(card.name);
    const edited = typeof element.text !== 'string' || await hashOf(element.text) !== card.hash;
    if (!edited && !node) { removed.add(element.id); continue; }
    let id = String(element.id);
    if (edited) {
      kept += 1;
      nodes.push(element);
    } else if (node && node.text !== element.text) {
      updated += 1;
      id = `minima:${card.name}:${await hashOf(node.text)}`;
      renamed.set(element.id, id);
      nodes.push({ ...element, id, text: node.text });
    } else nodes.push(element);
    ids.set(card.name, id);
    const rect = rectOf(element);
    if (rect) placed.set(card.name, rect);
  }

  const occupied = nodes.map(rectOf).filter(rect => rect !== null);
  const rects = layOut(root, node => placed.get(nameOf(node)) ?? null, occupied);
  const missing = [...wanted].filter(([name]) => !ids.has(name));
  for (const [name, node] of missing) {
    const id = `minima:${name}:${await hashOf(node.text)}`;
    ids.set(name, id);
    nodes.push({ id, type: 'text', text: node.text, ...rects.get(node) });
  }

  const edges = (existing?.edges ?? [])
    .filter(edge => !removed.has(edge.fromNode) && !removed.has(edge.toNode))
    .map(edge => renamed.has(edge.fromNode) || renamed.has(edge.toNode)
      ? { ...edge, fromNode: renamed.get(edge.fromNode) ?? edge.fromNode, toNode: renamed.get(edge.toNode) ?? edge.toNode }
      : edge);
  // Only a new card gets an edge: one the reader deleted or drew again stays as they left it.
  const added = new Set(missing.map(([name]) => name));
  for (const parent of wanted.values()) {
    for (const child of parent.children) {
      if (!added.has(nameOf(child))) continue;
      const id = 'minima:edge:' + nameOf(child);
      if (edges.some(edge => edge.id === id)) continue;
      edges.push({
        id, fromNode: ids.get(nameOf(parent)), toNode: ids.get(nameOf(child)),
        ...sidesBetween(rects.get(parent)!, rects.get(child)!), toEnd: 'none',
      });
    }
  }
  return {
    content: write({ nodes, edges, rest: existing?.rest ?? {} }),
    changes: { added: missing.length, updated, kept, removed: removed.size },
  };
}
