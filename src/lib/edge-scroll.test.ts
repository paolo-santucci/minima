/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { EdgeScroll, type ScrollEdges } from './edge-scroll';

function setup(at: Partial<ScrollEdges> = {}) {
  const edges = { start: false, end: false, ...at };
  const cross = vi.fn();
  return { edges, cross, scroll: new EdgeScroll(() => ({ ...edges }), cross) };
}

describe('EdgeScroll with a wheel', () => {
  it('goes on to the next chapter when the wheel starts at the end, and back from the start', () => {
    const end = setup({ end: true });
    end.scroll.wheel(120, 0);
    expect(end.cross.mock.calls).toEqual([[1]]);
    const start = setup({ start: true });
    start.scroll.wheel(-120, 0);
    expect(start.cross.mock.calls).toEqual([[-1]]);
  });
  it('stays in the chapter while the scroll that reached the end is still running', () => {
    const { edges, cross, scroll } = setup();
    scroll.wheel(120, 0);
    edges.end = true;
    for (let at = 50; at < 1000; at += 50) scroll.wheel(60, at);
    expect(cross).not.toHaveBeenCalled();
    scroll.wheel(120, 1300);
    expect(cross).toHaveBeenCalledTimes(1);
  });
  it('crosses once per gesture, however long its momentum lasts', () => {
    const { cross, scroll } = setup({ start: true, end: true });
    for (let at = 0; at < 1000; at += 20) scroll.wheel(30, at);
    expect(cross).toHaveBeenCalledTimes(1);
  });
  it('ignores a nudge and the direction whose edge is not reached', () => {
    const { cross, scroll } = setup({ end: true });
    scroll.wheel(20, 0);
    scroll.wheel(-300, 1000);
    expect(cross).not.toHaveBeenCalled();
  });
});

describe('EdgeScroll with a finger', () => {
  const drag = (scroll: EdgeScroll, from: [number, number], to: [number, number]) => {
    scroll.startTouch({ x: from[0], y: from[1] });
    scroll.endTouch({ x: to[0], y: to[1] });
  };
  it('goes on when the drag starts at the end, and back from the start', () => {
    const { cross, scroll } = setup({ start: true, end: true });
    drag(scroll, [200, 600], [210, 400]);
    drag(scroll, [200, 300], [210, 500]);
    expect(cross.mock.calls).toEqual([[1], [-1]]);
  });
  it('judges the edge where the finger went down, not where the drag ended', () => {
    const { edges, cross, scroll } = setup();
    scroll.startTouch({ x: 200, y: 600 });
    edges.end = true;
    scroll.endTouch({ x: 200, y: 100 });
    expect(cross).not.toHaveBeenCalled();
  });
  it('ignores short, sideways and cancelled drags', () => {
    const { cross, scroll } = setup({ start: true, end: true });
    drag(scroll, [200, 600], [200, 570]);
    drag(scroll, [300, 600], [100, 500]);
    scroll.startTouch({ x: 200, y: 600 });
    scroll.cancelTouch();
    scroll.endTouch({ x: 200, y: 300 });
    expect(cross).not.toHaveBeenCalled();
  });
});
