/* SPDX-License-Identifier: MPL-2.0 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SelectionTurn, SELECTION_TURN_DWELL } from './selection-turn';

describe('SelectionTurn', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const setup = () => {
    const turn = vi.fn();
    return { turn, selection: new SelectionTurn(turn) };
  };

  it('turns once the selection has rested beyond the page', () => {
    const { turn, selection } = setup();
    selection.moved(1);
    vi.advanceTimersByTime(SELECTION_TURN_DWELL - 1);
    expect(turn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(turn.mock.calls).toEqual([[1]]);
  });

  it('counts the rest from the arrival beyond the page, not from the last tremble there', () => {
    const { turn, selection } = setup();
    selection.moved(-1);
    vi.advanceTimersByTime(SELECTION_TURN_DWELL / 2);
    selection.moved(-1);
    vi.advanceTimersByTime(SELECTION_TURN_DWELL / 2);
    expect(turn.mock.calls).toEqual([[-1]]);
  });

  it('forgets the turn when the selection comes back, or the finger lifts', () => {
    const { turn, selection } = setup();
    selection.moved(1);
    selection.moved(0);
    vi.advanceTimersByTime(SELECTION_TURN_DWELL);
    selection.moved(1);
    selection.released();
    vi.advanceTimersByTime(SELECTION_TURN_DWELL);
    expect(turn).not.toHaveBeenCalled();
  });

  it('turns one page at a time: the selection must come back into the page before the next', () => {
    const { turn, selection } = setup();
    selection.moved(1);
    vi.advanceTimersByTime(SELECTION_TURN_DWELL);
    selection.moved(1);
    vi.advanceTimersByTime(5 * SELECTION_TURN_DWELL);
    expect(turn).toHaveBeenCalledTimes(1);
    selection.moved(0);
    selection.moved(1);
    vi.advanceTimersByTime(SELECTION_TURN_DWELL);
    expect(turn).toHaveBeenCalledTimes(2);
  });

  it('starts the rest again when the selection leaves by the other side', () => {
    const { turn, selection } = setup();
    selection.moved(1);
    vi.advanceTimersByTime(SELECTION_TURN_DWELL / 2);
    selection.moved(-1);
    vi.advanceTimersByTime(SELECTION_TURN_DWELL / 2);
    expect(turn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(SELECTION_TURN_DWELL / 2);
    expect(turn.mock.calls).toEqual([[-1]]);
  });
});
