// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { lastVisibleLines } from './passage-anchor';

const PAGE = { top: 0, left: 0, bottom: 800, right: 1000 };
const line = (top: number, left: number, right: number) => ({ top, bottom: top + 24, left, right });

describe('lastVisibleLines', () => {
  it('is the box around the lines of a passage in one column', () => {
    expect(lastVisibleLines([line(100, 300, 700), line(130, 200, 700), line(160, 200, 260)], PAGE))
      .toEqual({ top: 100, bottom: 184, left: 200, right: 700 });
  });
  it('keeps only the last column of a passage that spans two', () => {
    expect(lastVisibleLines([line(740, 50, 450), line(770, 50, 450), line(40, 550, 950), line(70, 550, 600)], PAGE))
      .toEqual({ top: 40, bottom: 94, left: 550, right: 950 });
  });
  it('leaves out the lines on another page', () => {
    expect(lastVisibleLines([line(40, -950, -50), line(770, 50, 450), line(40, 1050, 1450)], PAGE))
      .toEqual(line(770, 50, 450));
  });
  it('joins the runs of one line although an inline element sits a little lower', () => {
    expect(lastVisibleLines([line(104, 100, 200), line(100, 200, 300)], PAGE))
      .toEqual({ top: 100, bottom: 128, left: 100, right: 300 });
  });
  it('is null when nothing is visible, and ignores empty boxes', () => {
    expect(lastVisibleLines([line(40, 1050, 1450)], PAGE)).toBeNull();
    expect(lastVisibleLines([{ top: 10, bottom: 10, left: 5, right: 5 }], PAGE)).toBeNull();
  });
});
