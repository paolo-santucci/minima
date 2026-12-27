// SPDX-License-Identifier: MPL-2.0
/**
 * The radial layout of an exported book map (spec OBS-012, OBS-013). Pure and deterministic.
 *
 * Every card has a direction from the book: the middle of a sector as wide as its share of the
 * highlights, where a chapter without any counts as one. It is placed along that direction at the first free distance from its ring outwards,
 * so no two cards overlap and an update puts new cards around those that are already there.
 */
import type { MapNode } from './map-tree';

/** A card on the canvas; `x` and `y` are its top left corner, as JSON Canvas stores them. */
export interface Rect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export type Side = 'top' | 'right' | 'bottom' | 'left';

/** Free space around every card. */
const GAP = 40;
/** Space between a card and the ring outside it, which its edge crosses. */
const RING_GAP = 100;
const TWELVE_O_CLOCK = -Math.PI / 2;
/** A branch opens at most this wide, so its cards stay on its own side of the book. */
const WIDEST_BRANCH = Math.PI * 2 / 3;

interface Point { readonly x: number; readonly y: number }
interface Size { readonly width: number; readonly height: number }
interface Placing { readonly node: MapNode; readonly parent: Placing | null; readonly depth: number; readonly angle: number }

const centreOf = (rect: Rect): Point => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
const reach = ({ width, height }: Size): number => Math.hypot(width, height) / 2;

/** A card with nothing outside it counts as one, so a chapter without highlights has a sector too. */
function weightOf(node: MapNode): number {
  return node.children.length === 0 ? 1 : node.children.reduce((total, child) => total + weightOf(child), 0);
}

/** Gives every node its direction, clockwise; the first child of the book is centred on 12 o'clock. */
function directions(root: MapNode): Placing[] {
  const placings: Placing[] = [];
  const visit = (node: MapNode, parent: Placing | null, angle: number, sector: number) => {
    const placing = { node, parent, depth: parent ? parent.depth + 1 : 0, angle };
    placings.push(placing);
    const total = weightOf(node);
    const span = parent ? Math.min(sector, WIDEST_BRANCH) : sector;
    let start = parent ? angle - span / 2 : angle - span * weightOf(node.children[0] ?? node) / total / 2;
    for (const child of node.children) {
      const width = span * weightOf(child) / total;
      visit(child, placing, start + width / 2, width);
      start += width;
    }
  };
  visit(root, null, TWELVE_O_CLOCK, Math.PI * 2);
  return placings;
}

const at = (centre: Point, angle: number, distance: number, { width, height }: Size): Rect => ({
  x: Math.round(centre.x + distance * Math.cos(angle) - width / 2),
  y: Math.round(centre.y + distance * Math.sin(angle) - height / 2),
  width, height,
});

/** True when the two cards overlap or are closer than the gap. */
const collide = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.width + GAP && b.x < a.x + a.width + GAP && a.y < b.y + b.height + GAP && b.y < a.y + a.height + GAP;

/** The distance at which a card moving outwards from `centre` has passed `obstacle`. */
function distancePast(obstacle: Rect, centre: Point, angle: number, size: Size): number {
  const from = centreOf(obstacle);
  const along = (direction: number, offset: number, halves: number): number =>
    Math.abs(direction) < 1e-9 ? Infinity : (offset + Math.sign(direction) * (halves + GAP)) / direction;
  return Math.min(
    along(Math.cos(angle), from.x - centre.x, (obstacle.width + size.width) / 2),
    along(Math.sin(angle), from.y - centre.y, (obstacle.height + size.height) / 2),
  );
}

/** The first free place at `distance` or beyond. It ends: a card moving straight out passes each obstacle once. */
function firstFree(centre: Point, angle: number, distance: number, size: Size, obstacles: readonly Rect[]): Rect {
  for (;;) {
    const rect = at(centre, angle, distance, size);
    const obstacle = obstacles.find(other => collide(rect, other));
    if (!obstacle) return rect;
    // The extra pixel absorbs rounding, so every step moves on.
    distance = Math.max(distance, distancePast(obstacle, centre, angle, size)) + 1;
  }
}

/** Distance of each ring of chapters: beyond the ring inside it, and long enough to hold its cards side by side. */
function ringDistances(placings: readonly Placing[]): number[] {
  const rings: number[] = [0];
  for (let depth = 1; ; depth += 1) {
    const onRing = (at: number) => placings.filter(({ node, depth }) => depth === at && node.kind !== 'hl').map(({ node }) => node);
    const cards = onRing(depth);
    if (cards.length === 0) return rings;
    const inner = Math.max(...onRing(depth - 1).map(reach));
    const around = cards.reduce((total, card) => total + card.width + GAP, 0) / (Math.PI * 2);
    rings.push(Math.max(rings[depth - 1] + inner + RING_GAP + Math.max(...cards.map(reach)), around));
  }
}

/**
 * Places every node of the map. `placed` answers where a node already is, which is kept; `occupied`
 * holds every card on the canvas, those included. Chapters go first, so highlights fill the space around them.
 */
export function layOut(root: MapNode, placed: (node: MapNode) => Rect | null, occupied: readonly Rect[]): Map<MapNode, Rect> {
  const placings = directions(root);
  const rings = ringDistances(placings);
  const rects = new Map<MapNode, Rect>();
  const obstacles = [...occupied];
  const place = (placing: Placing) => {
    const { node, parent, depth } = placing;
    let rect = placed(node);
    if (!rect) {
      rect = parent ? beside(placing, parent) : at({ x: 0, y: 0 }, 0, 0, node);
      obstacles.push(rect);
    }
    rects.set(node, rect);

    /** Outwards from the parent, which the reader may have moved: the branch turns with it. */
    function beside({ angle }: Placing, parent: Placing): Rect {
      const centre = centreOf(rects.get(root)!);
      const from = centreOf(rects.get(parent.node)!);
      const distance = Math.hypot(from.x - centre.x, from.y - centre.y);
      const turned = distance < 1 ? angle : Math.atan2(from.y - centre.y, from.x - centre.x) + angle - parent.angle;
      const beyond = distance + reach(parent.node) + RING_GAP + reach(node);
      return firstFree(centre, turned, node.kind === 'hl' ? beyond : Math.max(beyond, rings[depth]), node, obstacles);
    }
  };
  const byDepth = placings.filter(({ node }) => node.kind !== 'hl').sort((a, b) => a.depth - b.depth);
  byDepth.forEach(place);
  placings.filter(({ node }) => node.kind === 'hl').forEach(place);
  return rects;
}

/** The sides an edge between two cards leaves and enters, chosen by the direction between them. */
export function sidesBetween(from: Rect, to: Rect): { fromSide: Side; toSide: Side } {
  const [a, b] = [centreOf(from), centreOf(to)];
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? { fromSide: 'right', toSide: 'left' } : { fromSide: 'left', toSide: 'right' };
  return dy > 0 ? { fromSide: 'bottom', toSide: 'top' } : { fromSide: 'top', toSide: 'bottom' };
}
