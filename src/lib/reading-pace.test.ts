/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { ReadingPace } from './reading-pace';
const point = (word: number, at: number, section = 0) => ({ section, word, at });
describe('adaptive reading pace', () => {
  it('starts from the saved speed and learns from a deliberate forward turn', () => {
    const pace = new ReadingPace(225);
    pace.observe(point(0,0), false);
    expect(pace.observe(point(300,60000), true)).toBe(240);
  });
  it('ignores jumps, reverse turns, section changes and repeated positions', () => {
    const pace = new ReadingPace(225);
    pace.observe(point(0,0), false);
    expect(pace.observe(point(300,60000), false)).toBe(225);
    expect(pace.observe(point(100,120000), true)).toBe(225);
    expect(pace.observe(point(400,180000,1), true)).toBe(225);
    expect(pace.observe(point(400,240000,1), true)).toBe(225);
  });
  it('ignores implausibly short and long samples', () => {
    const pace = new ReadingPace(225);
    pace.observe(point(0,0), false);
    expect(pace.observe(point(300,1000), true)).toBe(225);
    expect(pace.observe(point(600,301000), true)).toBe(225);
    expect(pace.observe(point(601,361000), true)).toBe(225);
  });
  it('discards a sample when interrupted and resumes on the next location', () => {
    const pace = new ReadingPace(225);
    pace.observe(point(0,0), false);
    pace.reset();
    expect(pace.observe(point(300,60000), true)).toBe(225);
    expect(pace.observe(point(600,120000), true)).toBe(240);
  });
  it('falls back for corrupt saved speeds', () => {
    expect(new ReadingPace(NaN).speed).toBe(225);
    expect(new ReadingPace(9999).speed).toBe(225);
  });
});
