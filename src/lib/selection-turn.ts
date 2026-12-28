/* SPDX-License-Identifier: MPL-2.0 */
/**
 * When a selection dragged out of the page turns it (bible §6.4). The page holds still while text is
 * selected; only an end of the selection that rests on another page asks for that page, and each
 * turn needs a new trip out of the page, so a finger left at the edge never runs through the book.
 * Pure apart from its timer: the engine says where the moving end is and does the turn.
 */

/** Which page the moving end of the selection is on: the one shown (0), or one to its left or right. */
export type SelectionSide = -1 | 0 | 1;

/** How long the selection rests beyond the page before it turns, in ms: long enough to pass the edge by mistake. */
export const SELECTION_TURN_DWELL = 600;

export class SelectionTurn {
  private waiting: { side: SelectionSide; timer: ReturnType<typeof setTimeout> } | null = null;
  /** Whether the selection has already turned the page and has not come back into it since. */
  private spent = false;

  constructor(private readonly turn: (side: -1 | 1) => void) {}

  moved(side: SelectionSide): void {
    if (side === 0) { this.released(); return; }
    if (this.spent || this.waiting?.side === side) return;
    this.forget();
    this.waiting = {
      side,
      timer: setTimeout(() => { this.waiting = null; this.spent = true; this.turn(side); }, SELECTION_TURN_DWELL),
    };
  }

  /** The finger or the button is up, or the selection is gone: nothing asks for a turn any more. */
  released(): void {
    this.forget();
    this.spent = false;
  }

  private forget(): void {
    if (this.waiting) clearTimeout(this.waiting.timer);
    this.waiting = null;
  }
}
