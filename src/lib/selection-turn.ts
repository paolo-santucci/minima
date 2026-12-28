/* SPDX-License-Identifier: MPL-2.0 */
/**
 * When a selection dragged to the edge of a page's text turns the page (bible §6.4). The page holds still
 * while text is selected; only an end of the selection that rests at the last or the first text of the
 * page asks for the next one, and each turn needs a new trip there, so a finger left at the edge never
 * runs through the book. Pure apart from its timer: the engine says what the end asks for and turns.
 */

/** What the dragged end of the selection asks for: the page before, this one (0) or the next, in reading order. */
export type PageAsked = -1 | 0 | 1;

/** How long the end rests there before the page turns, in ms: long enough to aim at the last word and let go. */
export const SELECTION_TURN_DWELL = 800;

export class SelectionTurn {
  private waiting: { asked: PageAsked; timer: ReturnType<typeof setTimeout> } | null = null;
  /** Whether the selection has already turned the page and has not come away from the edge since. */
  private spent = false;

  constructor(private readonly turn: (direction: -1 | 1) => void) {}

  moved(asked: PageAsked): void {
    if (asked === 0) { this.released(); return; }
    if (this.spent || this.waiting?.asked === asked) return;
    this.forget();
    this.waiting = {
      asked,
      timer: setTimeout(() => { this.waiting = null; this.spent = true; this.turn(asked); }, SELECTION_TURN_DWELL),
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
