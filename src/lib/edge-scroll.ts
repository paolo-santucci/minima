/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Recognises "keep scrolling past the end of the chapter" in the Scroll layout (bible §9.2). Each
 * chapter is a scroll area of its own, so without this a reader who scrolls with a finger or a wheel
 * would stop at its last line. A gesture counts only when the chapter's edge was already reached
 * as it began: the scroll that arrives at the edge, with its momentum, never leaves the chapter.
 * Pure: the engine feeds it the events and does the crossing.
 */
export type ScrollDirection = 1 | -1;
export interface ScrollEdges { start: boolean; end: boolean }
export interface TouchPoint { x: number; y: number }

/** How far a gesture must go beyond the edge, in CSS pixels: the same distance as a page swipe. */
export const EDGE_DISTANCE = 50;
/** Wheel events closer than this, in ms, are one gesture; momentum keeps them coming. */
const WHEEL_GAP = 200;

export class EdgeScroll {
  private wheelRun: { at: number; edges: ScrollEdges; travelled: number; spent: boolean } | null = null;
  private touch: { from: TouchPoint; edges: ScrollEdges } | null = null;

  /** @param edges which ends were on screen: before the wheel event of time `at`, or now without one. */
  constructor(private readonly edges: (at?: number) => ScrollEdges, private readonly cross: (direction: ScrollDirection) => void) {}

  /** @param delta vertical distance in CSS pixels, positive downwards. @param at event time in ms. */
  wheel(delta: number, at: number): void {
    if (!this.wheelRun || at - this.wheelRun.at > WHEEL_GAP) {
      this.wheelRun = { at, edges: this.edges(at), travelled: 0, spent: false };
    }
    const run = this.wheelRun;
    run.at = at;
    // A change of direction starts the distance again, so a wobble does not add up.
    run.travelled = Math.sign(delta) === Math.sign(run.travelled) ? run.travelled + delta : delta;
    if (run.spent || Math.abs(run.travelled) < EDGE_DISTANCE || !reached(run.edges, run.travelled)) return;
    run.spent = true;
    this.cross(run.travelled > 0 ? 1 : -1);
  }

  /** A single finger went down; anything else (a second finger, a selection) is `cancelTouch`. */
  startTouch(from: TouchPoint): void { this.touch = { from, edges: this.edges() }; }

  cancelTouch(): void { this.touch = null; }

  endTouch(to: TouchPoint): void {
    const touch = this.touch;
    this.touch = null;
    if (!touch) return;
    // The page follows the finger: moving it up scrolls forward.
    const travelled = touch.from.y - to.y;
    if (Math.abs(travelled) < EDGE_DISTANCE || Math.abs(travelled) <= Math.abs(to.x - touch.from.x)) return;
    if (reached(touch.edges, travelled)) this.cross(travelled > 0 ? 1 : -1);
  }
}

const reached = (edges: ScrollEdges, travelled: number): boolean => travelled > 0 ? edges.end : edges.start;
